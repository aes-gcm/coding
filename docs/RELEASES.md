# Releases

Installed copies update themselves from the releases on GitHub. This is what a release is, and how to make one.

## Making one

On the maintainer's computer, on a clean `main` that is pushed:

```sh
npm version 0.3.0 --no-git-tag-version      # and commit, push
npm run typecheck && npm test
node scripts/release.mjs /tmp/release --publish notes.md
```

`notes.md` is what people read on GitHub. The script builds everything, signs it, reads it back as an installed copy does,
and publishes `coding-<version>.tar.gz`, `latest.json` and `install.mjs`. The newest release is what installed copies take, so
a bad one is repaired by publishing the next one; they never go back to an older version.

## The key

coding works without asking, so a forged update would hand over the whole computer. `latest.json` names the version, the size
and the SHA-256 of the archive and is signed with Ed25519. The private key is only in `~/.config/coding-release/key.pem` on the
maintainer's computer, not on GitHub: access to the repository alone is not enough to publish an update that installed copies
accept. The public half is `KEYS` in `src/update/release.ts`.

Keep a copy of the key somewhere safe. When it is lost, installed copies take no more updates, and everyone has to run the
installer again. To change it, add the new public key to `KEYS`, release that with the old key, and use the new one from then
on.

The very first installation cannot check a signature by itself: there the trust is in GitHub and HTTPS.

## Where things are

```
<root>/bin/coding.js          starts the version named in `current`; what the command, new windows and the login start
<root>/current                the version to start
<root>/versions/<version>/    a release, whole; the last three are kept
<root>/node/                  Node.js, if the installer had to bring it
<root>/tools/                 Cloudflare's tool, for `coding remote setup`
```

`<root>` is `~/.local/share/coding`, on Windows `%LOCALAPPDATA%\Programs\coding`. A new version is unpacked next to the others,
started once with `--version`, and only then named in `current`. A session that is open goes on with what it has in memory.

The background process of [remote control](REMOTE.md) updates too, and starts again on the new version when no phone is
connected. The computer that set up the page uploads it again then.

A clone of the repository is not touched by any of this: `git pull && npm install`.
