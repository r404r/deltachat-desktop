/// Fallback used only when `git describe --tags` fails.
/// A present version keeps the `r404r-v` prefix so it cannot collide with
/// upstream's bare `v{version}`. A missing version is `unknown`.
pub(crate) fn fallback_git_ref(version: Option<&str>, sha: Option<&str>) -> String {
    let version = version.map(str::trim).filter(|value| !value.is_empty());
    let Some(version) = version else {
        return "unknown".to_owned();
    };
    match sha.map(str::trim).filter(|value| !value.is_empty()) {
        Some(sha) => format!("r404r-v{version}-g{sha}"),
        None => format!("r404r-v{version}"),
    }
}

#[cfg(test)]
mod tests {
    use super::fallback_git_ref;

    #[test]
    fn fallback_strings_do_not_call_git() {
        assert_eq!(
            fallback_git_ref(Some("2.69.1"), Some("abc1234")),
            "r404r-v2.69.1-gabc1234"
        );
        assert_eq!(fallback_git_ref(Some("2.69.1"), None), "r404r-v2.69.1");
        assert_eq!(fallback_git_ref(None, Some("abc1234")), "unknown");
        assert_ne!(fallback_git_ref(Some("2.69.1"), None), "v2.69.1");
    }
}
