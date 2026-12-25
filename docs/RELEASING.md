# Releasing Usagii

Branches, version numbers and tags are covered in rule 8 of [AGENTS.md](../AGENTS.md). This page covers what an update
needs besides that: the notes people read, and the key that proves an update comes from us.

## Release notes

`CHANGELOG.md` is the only place release notes are written. The app shows them in Settings, GitHub shows them on the
release page, and the installer ships with them. Add a line there in the pull request that makes the change.

```md
## Unreleased

### New

- **Agents can change settings.** Ask in a chat. You see each change before you allow it.
- **Usage for more plans.** ChatGPT, Antigravity and Copilot show what you have left.

### Better

- Settings are easier to scan and search.

### Fixed

- Restoring a backup no longer loses newer chats.
```

| Markdown | In the app |
| --- | --- |
| `## Unreleased` | Not shown. `bun run version:bump` turns it into `## 0.2.0 - 2026-12-24`. |
| `## 0.2.0 - 2026-12-24` | The version, with its release date. |
| `### New`, `### Better`, `### Fixed` | The label on the left. |
| `- **Title.** Description` | A title with its description below. These sit side by side, two to a row. |
| `- Text` | One plain line, below the titled ones of the same label. |
| An indented line under a bullet | Goes on with that bullet. |
| Links, code and italics | Only their text. |
| Paragraphs, pictures, tables | Not shown in the app; GitHub shows them. |

The order in the app is always New, Better, Fixed. A title holds 120 characters, a text 280, and each label 32 notes.

## The signing key, once

Usagii only installs downloads signed with our key. Whoever has the key can ship an update to everyone, and without it
nobody can, so it needs a backup outside GitHub.

1. Make the key with a password: `bunx tauri signer generate -w usagii.key`
2. Store `usagii.key` and its password in a password manager. If they are lost, everyone has to install the next version
   by hand.
3. Add them to the repository's Actions secrets as `TAURI_SIGNING_PRIVATE_KEY` (the content of `usagii.key`) and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
4. Put the content of `usagii.key.pub` in `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`. This one is public.
5. Delete `usagii.key` from the computer.

Without step 4 a copy of Usagii finds new versions but opens the download page instead of installing them, and
`release.yml` stops before building.

## What a tag does

`release.yml` checks that the version has notes, builds and signs the installer, and publishes it with its signature,
`latest.json` and `SHA256SUMS.txt`. A tag with a `-`, such as `v0.3.0-beta.1`, is a pre-release, which only people on the
Beta channel are offered.

The app finds versions through GitHub's release list. It downloads one only through the `latest.json` of that exact
version, and the signature names the version too, so an old installer can't be passed off as a new one.
