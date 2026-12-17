# Working on this fork

A copy of T3 Code with a few extra shortcuts. Features live on `div/custom`, and `main` mirrors the original. If this file and `AGENTS.md` disagree, follow this one.

## Adding a feature

1. Look for it in the app first. Some commands ship without a key and only need one set in Settings → Keybindings.
2. Describe how it will look and behave, then wait for a yes.
3. Build that one feature. Every stock key, menu and search must still behave as before.
4. Try it in a throwaway copy: `vp run dev --home-dir <temporary folder> --no-seed`. The real data in `~/.t3/userdata` is off limits.
5. Run `vp run check:changed`, then `vp run build` in `apps/web`, and hand it over to try in the real app.
6. Keep the feature list at the top of `README.md` true when a feature is added, changed or removed. Each one is a bullet with its shortcut, name and file, and the details go in bullets under it.

## Where the code goes

The desktop app runs its own server and takes only its screens from this repo, through **View → Use Custom Frontend…**. So:

- Stay inside `apps/web`. Edits anywhere else do nothing in the installed app.
- That server throws away keybinding commands it has never heard of. Listen for the key in the feature itself, as `ProjectFinder.tsx` does.
- A feature is one file in `apps/web/src/fork/`, mounted from the original code in a line or two. The less original code is touched, the fewer conflicts each new version brings. Build it from the app's own components and helpers.
- `AGENTS.md` also asks for translations, mobile support, a pass over every surface and PR screenshots. Skip all of that here.

## Committing

- Ask before every commit, amend, rebase and push. One yes covers one time.
- One feature per commit, with its README change in the same commit.
- The subject names the shortcut and what it does: `feat(web): Cmd+Option+P opens a finder to search and switch projects`. No AI attribution.
- Push only to `origin`, which is public. Never push to `upstream` or open a pull request on the original project.

## Moving to a new T3 Code version

Wait until the desktop app has updated, then move to the tag with the same version. A newer one may not work with the app's server.

```sh
git fetch upstream --tags
git rebase --onto <new tag> <old tag> div/custom
vp i
```

Repeat steps 4 and 5 above and change the version in `README.md`.
