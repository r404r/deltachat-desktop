import { readFileSync, readdirSync, existsSync, writeFileSync } from 'fs'
import { join } from 'path'

const checkOnly = process.argv.includes('--check')

// Get version from argument or from root package.json
const args = process.argv.slice(2)
const versionArg = args.find(arg => !arg.startsWith('--'))
const rootPackageJson = JSON.parse(readFileSync('package.json', 'utf8'))

let version
if (versionArg) {
  if (checkOnly) {
    console.error('❌ Error: Cannot use --check with a version argument')
    console.error('Usage: node bin/build/update_desktop_version.js [version]')
    console.error('   or: node bin/build/update_desktop_version.js --check')
    process.exit(1)
  }

  // remove 'v' prefix if present
  version = versionArg.replace(/^v/, '')

  // Update root package.json
  rootPackageJson.version = version
  writeFileSync(
    'package.json',
    JSON.stringify(rootPackageJson, null, 2) + '\n',
    'utf8'
  )
  console.log(`✅ Updated root package.json to ${version}`)
} else {
  // No argument - use version from root package.json
  version = rootPackageJson.version
}

const packagesDirectory = 'packages'
const packageDirectories = readdirSync(packagesDirectory)

let checkFailed = false

packageDirectories
  .filter(dir => dir.startsWith('target-'))
  .forEach(dir => {
    const packageJsonPath = join(packagesDirectory, dir, 'package.json')
    if (existsSync(packageJsonPath)) {
      const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
      if (checkOnly) {
        if (packageJson.version !== version) {
          checkFailed = true
          console.log(
            `- ${packageJson.name} has incorrect version: (expected ${version}) (actual ${packageJson.version})`
          )
        }
      } else {
        packageJson.version = version
        writeFileSync(
          packageJsonPath,
          JSON.stringify(packageJson, null, 2) + '\n'
        )
        console.log(`✅ Updated ${packageJson.name} to ${version}`)
      }
    }
  })

// check Cargo.toml. A tree without the Tauri crate skips this whole section.

const cargoFilePath = './packages/target-tauri/src-tauri/Cargo.toml'

function readCatalogJsonrpcVersion() {
  const catalogPath = 'pnpm-workspace.yaml'
  const catalog = readFileSync(catalogPath, 'utf8')
  const match =
    /['"]@deltachat\/jsonrpc-client['"]\s*:\s*['"]?v?(\d+\.\d+\.\d+)['"]?/.exec(
      catalog
    )
  if (!match) {
    console.error(
      '❌ Error: pnpm-workspace.yaml catalog has no @deltachat/jsonrpc-client version'
    )
    process.exit(1)
  }
  return match[1]
}

function readCoreCrateSpec(cargoToml, crateName) {
  const escaped = crateName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(
    `(^|\\n)\\s*${escaped}\\s*=\\s*\\{([^}]*)\\}`,
    'm'
  ).exec(cargoToml)
  if (!match) {
    return null
  }
  const body = match[2]
  const tag = /tag\s*=\s*["']([^"']+)["']/.exec(body)
  const depVersion = /version\s*=\s*["']([^"']+)["']/.exec(body)
  return {
    tag: tag ? tag[1] : null,
    version: depVersion ? depVersion[1] : null,
  }
}

if (!existsSync(cargoFilePath)) {
  console.log(
    'ℹ️ packages/target-tauri/src-tauri/Cargo.toml is absent; skipping Cargo package version and core tag/version checks'
  )
} else {
  const configFile = readFileSync(cargoFilePath, 'utf8')
  const packageVersionMatch = /^version = "(.*?)"/m.exec(configFile)
  const currentVersionInCargo = packageVersionMatch
    ? packageVersionMatch[1]
    : null

  if (checkOnly) {
    if (currentVersionInCargo !== version) {
      checkFailed = true
      console.log(
        `- delta tauri has incorrect version: (expected ${version}) (actual ${currentVersionInCargo})`
      )
    }

    // Core tag and version follow the catalog, not the desktop app version.
    const coreVersion = readCatalogJsonrpcVersion()
    const expectedTag = `v${coreVersion}`
    for (const crateName of ['deltachat', 'deltachat-jsonrpc']) {
      const spec = readCoreCrateSpec(configFile, crateName)
      if (
        !spec ||
        spec.tag !== expectedTag ||
        spec.version !== coreVersion
      ) {
        checkFailed = true
        console.log(
          `- ${crateName} tag/version does not match catalog @deltachat/jsonrpc-client ${coreVersion}: (expected tag ${expectedTag}, version ${coreVersion}) (actual tag ${spec ? spec.tag : 'missing'}, version ${spec ? spec.version : 'missing'})`
        )
      }
    }
  } else {
    writeFileSync(
      cargoFilePath,
      configFile.replace(/^version = "(.*?)"/m, `version = "${version}"`),
      'utf8'
    )
    console.log(`✅ Updated Cargo.toml to ${version}`)
  }
}

if (checkOnly) {
  if (checkFailed) {
    console.log(
      "\n❌ Check failed, make sure you have run 'pnpm update:target-versions'"
    )
    process.exit(1)
  } else {
    console.log('\n✅ All versions are in sync!')
  }
} else {
  console.log(`\n✅ All versions updated to ${version}!`)
}
