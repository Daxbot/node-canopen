# Release process

A release moves the changes on `dev` to `main` and to npm. The version
changes only in the release process. The tags are the version with no `v`
prefix, for example `8.0.1`. Do these steps in this order:

1. Merge the feature branches into `dev`.
2. Run `git fetch --tags`. Find the tag of the last release with
   `git describe --tags --abbrev=0 origin/main`. Read the changes since
   that tag with `git log <tag>..origin/dev` and
   `git diff <tag> origin/dev -- MIGRATION.md`. Choose the level of the
   release:
   - major, if `MIGRATION.md` has a new section, such as
     `Version 8 to 9`. The release breaks code that uses the library.
   - minor, if the release adds a feature and breaks no code that uses
     the library.
   - patch, if the release has only bug fixes.
3. On `dev`, run `npm version <level> --no-git-tag-version`, with the level
   from step 2. The command changes `package.json` and
   `package-lock.json`. Commit the two files with the new version as the
   message, and push `dev`.
4. Open a pull request from `dev` to `main` with the title
   `Release/<version>`, for example `Release/8.1.0`. Do not merge other
   work into `dev` while the pull request is open, because that work then
   goes into the release.
5. If all of the checks pass, a maintainer merges the pull request with a
   merge commit. Do not squash or rebase, because then step 8 fails.
6. A maintainer tags the merge commit and pushes the tag:
7. A maintainer publishes the release on npm. `npm publish` packs the files
   in the working tree, so first make sure that `git status` shows no
   changes and no untracked files.

   ```sh
   npm ci && npm test && npm publish
   ```

8. Move `dev` up to `main`, and push `dev`:

   ```sh
   git switch dev
   git merge --ff-only main
   git push origin dev
   ```

An agent does not do steps 5, 6 and 7.

