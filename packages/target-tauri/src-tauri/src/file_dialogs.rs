use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

use anyhow::Context;
use log::{info, warn};
use serde::Deserialize;
use tauri::AppHandle;
use tauri_plugin_dialog::{DialogExt, FilePath};

#[tauri::command]
pub(crate) async fn download_file(
    app: AppHandle,
    path_to_source: &str,
    filename: &str,
) -> Result<(), String> {
    use tauri_plugin_dialog::DialogExt;

    let (tx, rx) = tokio::sync::oneshot::channel::<Option<FilePath>>();

    app.dialog()
        .file()
        .set_file_name(filename)
        .save_file(|path| {
            if tx.send(path).is_err() {
                warn!("download_file: receiver dropped");
            }
        });

    let file_path = rx
        .await
        .context("the sender dropped")
        .map_err(|err| format!("{err:#}"))?;

    if let Some(file_path) = file_path {
        fs::copy(
            path_to_source,
            file_path.into_path().map_err(|err| format!("{err:#}"))?,
        )
        .map_err(|err| format!("{err:#}"))?;
    } else {
        info!("User aborted save-file dialog");
    }
    Ok(())
}

#[derive(Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum OpenProperties {
    OpenFile,
    OpenDirectory,
    CreateDirectory,
    MultiSelections,
}

#[derive(Debug, Deserialize)]
pub(crate) struct Filter {
    name: String,
    extensions: Vec<String>,
}

#[tauri::command]
pub(crate) async fn show_open_file_dialog(
    app: AppHandle,
    title: Option<&str>,
    filters: Option<Vec<Filter>>,
    properties: Vec<OpenProperties>,
    default_path: Option<&str>,
) -> Result<Vec<tauri_plugin_dialog::FilePath>, String> {
    info!("show_open_file_dialog\n\n{title:?}{filters:?}{properties:?}{default_path:?}");

    //bug: file attaching. -> * filter not recognized

    let mut dialog = app
        .dialog()
        .file()
        .set_can_create_directories(properties.contains(&OpenProperties::CreateDirectory));

    if let Some(title) = title {
        dialog = dialog.set_title(title);
    }

    if let Some(default_path) = default_path {
        dialog = dialog.set_directory(default_path);
    }

    if let Some(filters) = filters {
        // macOS merges all filters into one
        // -> also it doesn't support `*` wildcards
        // So in this case we skip adding the filter
        if !(cfg!(target_os = "macos")
            && filters
                .iter()
                .any(|filter| filter.extensions.contains(&"*".to_owned())))
        {
            // TODO: Find out if "*" filter is a problem on other platforms,
            // If so, make an issue on https://github.com/PolyMeilex/rfd/issues
            for filter in filters {
                dialog = dialog.add_filter(
                    filter.name,
                    &filter
                        .extensions
                        .iter()
                        .map(|s| s.as_str())
                        .collect::<Vec<&str>>(),
                );
            }
        }
    }

    let (tx, rx) = tokio::sync::oneshot::channel::<Option<Vec<FilePath>>>();

    if properties.contains(&OpenProperties::OpenFile) {
        if properties.contains(&OpenProperties::MultiSelections) {
            dialog.pick_files(|path| {
                if tx.send(path).is_err() {
                    warn!("download_file: receiver dropped");
                }
            });
        } else {
            dialog.pick_file(|path| {
                if tx.send(path.map(|file| vec![file])).is_err() {
                    warn!("download_file: receiver dropped");
                }
            });
        }
    } else if properties.contains(&OpenProperties::OpenDirectory) {
        #[cfg(any(target_os = "ios", target_os = "android"))]
        {
            return Err("opening folders is not supported by tauri on ios and android".to_owned());
        }
        #[cfg(not(any(target_os = "ios", target_os = "android")))]
        {
            if properties.contains(&OpenProperties::MultiSelections) {
                dialog.pick_folders(|path| {
                    if tx.send(path).is_err() {
                        warn!("download_file: receiver dropped");
                    }
                });
            } else {
                dialog.pick_folder(|path| {
                    if tx.send(path.map(|folder: FilePath| vec![folder])).is_err() {
                        warn!("download_file: receiver dropped");
                    }
                });
            }
        }
    } else {
        return Err(
            "Open Properties missing, must contain one of OpenFile or OpenDirectory".to_owned(),
        );
    }

    if let Some(files) = rx
        .await
        .context("the sender dropped")
        .map_err(|err| format!("{err:#}"))?
    {
        Ok(files)
    } else {
        info!("User aborted open dialog");
        Ok(vec![])
    }
}

/// One entry of `Runtime.downloadFiles`. Field names match the camelCase
/// objects the frontend already sends to Electron `saveFiles`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DownloadFileItem {
    path_to_source: String,
    filename: String,
}

/// Export several attachments into one directory chosen by the user.
///
/// Mirrors Electron `saveFiles` (`packages/target-electron/src/ipc.ts`):
/// one folder picker, basename-only destination names, and `name (n).ext`
/// when the destination is already taken. Cancel and an empty list are
/// successful no-ops. `pick_folder` is the same callback shape as
/// `show_open_file_dialog`.
#[tauri::command]
pub(crate) async fn download_files(
    app: AppHandle,
    files: Vec<DownloadFileItem>,
) -> Result<(), String> {
    if files.is_empty() {
        return Ok(());
    }

    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        let _ = (app, files);
        return Err(
            "opening folders is not supported by tauri on ios and android".to_owned(),
        );
    }

    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        let (tx, rx) = tokio::sync::oneshot::channel::<Option<FilePath>>();

        app.dialog().file().pick_folder(|path| {
            if tx.send(path).is_err() {
                warn!("download_files: receiver dropped");
            }
        });

        let dir = rx
            .await
            .context("the sender dropped")
            .map_err(|err| format!("{err:#}"))?;

        let Some(dir) = dir else {
            info!("User aborted save-files dialog");
            return Ok(());
        };
        let dir = dir.into_path().map_err(|err| format!("{err:#}"))?;

        for file in &files {
            let filename = sanitize_download_filename(&file.filename);
            copy_without_overwrite(&dir, &filename, Path::new(&file.path_to_source))?;
        }
        Ok(())
    }
}

/// Keep only the final path segment, so a filename cannot escape `dir`.
pub(crate) fn sanitize_download_filename(filename: &str) -> String {
    let normalized = filename.trim().replace('\\', "/");
    let base = Path::new(&normalized)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("")
        .trim();
    if base.is_empty() || base == "." || base == ".." {
        "file".to_owned()
    } else {
        base.to_owned()
    }
}

/// `attempt == 0` keeps `filename`. Later attempts match Electron
/// `path.parse`: `photo.jpg` → `photo (1).jpg`, `a.tar.gz` → `a.tar (1).gz`.
pub(crate) fn download_destination_name(filename: &str, attempt: u32) -> String {
    if attempt == 0 {
        return filename.to_owned();
    }
    let path = Path::new(filename);
    let stem = path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or(filename);
    match path.extension().and_then(|ext| ext.to_str()) {
        Some(ext) if !stem.is_empty() => format!("{stem} ({attempt}).{ext}"),
        _ => format!("{filename} ({attempt})"),
    }
}

fn copy_exclusive(src: &Path, dest: &Path) -> std::io::Result<u64> {
    let mut output = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dest)?;
    let mut input = fs::File::open(src)?;
    std::io::copy(&mut input, &mut output)
}

fn copy_without_overwrite(dir: &Path, filename: &str, src: &Path) -> Result<(), String> {
    for attempt in 0..1_000_000_000u32 {
        let name = download_destination_name(filename, attempt);
        let dest: PathBuf = dir.join(&name);
        if !dest.starts_with(dir) {
            return Err("refusing path outside destination directory".to_owned());
        }
        match copy_exclusive(src, &dest) {
            Ok(_) => return Ok(()),
            Err(err) if err.kind() == ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(format!("{err:#}")),
        }
    }
    Err("could not find an unoccupied name for file".to_owned())
}

#[cfg(test)]
mod tests {
    use super::{
        copy_without_overwrite, download_destination_name, sanitize_download_filename,
    };
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn sanitize_takes_basename_only() {
        assert_eq!(sanitize_download_filename("a/b/c.txt"), "c.txt");
        assert_eq!(
            sanitize_download_filename("..\\..\\secret.txt"),
            "secret.txt"
        );
        assert_eq!(sanitize_download_filename(".."), "file");
        assert_eq!(sanitize_download_filename(""), "file");
        assert_eq!(sanitize_download_filename("   "), "file");
        assert_eq!(sanitize_download_filename("ok.png"), "ok.png");
    }

    #[test]
    fn destination_name_matches_electron_save_files() {
        assert_eq!(download_destination_name("photo.jpg", 0), "photo.jpg");
        assert_eq!(download_destination_name("photo.jpg", 1), "photo (1).jpg");
        assert_eq!(download_destination_name("photo.jpg", 2), "photo (2).jpg");
        assert_eq!(download_destination_name("README", 1), "README (1)");
        assert_eq!(
            download_destination_name(".gitignore", 1),
            ".gitignore (1)"
        );
        assert_eq!(download_destination_name("a.tar.gz", 1), "a.tar (1).gz");
    }

    #[test]
    fn copy_skips_occupied_names() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("dc-download-files-{nanos}"));
        fs::create_dir_all(&dir).unwrap();
        let src = dir.join("src.bin");
        fs::write(&src, b"hello").unwrap();
        fs::write(dir.join("photo.jpg"), b"occupied").unwrap();

        copy_without_overwrite(&dir, "photo.jpg", &src).unwrap();

        assert_eq!(fs::read(dir.join("photo.jpg")).unwrap(), b"occupied");
        assert_eq!(fs::read(dir.join("photo (1).jpg")).unwrap(), b"hello");
        fs::remove_dir_all(&dir).unwrap();
    }
}
