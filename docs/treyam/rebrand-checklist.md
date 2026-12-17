# Rebrand checklist

The T3 Code trademark policy (see [TRADEMARK.md](../../TRADEMARK.md)) requires a fork to use its
own name, logos and icons and to state clearly that it is unofficial. This list tracks what is left.
Nothing may be published (public repo releases, app stores, npm, websites) until every box that is
marked **blocking** is ticked.

Counts were measured on 17 Dec 2026 at the import commit, excluding `.repos/`.

## Blocking for any public release

- [ ] Replace every image in `assets/` (`assets/prod`, `assets/dev`, `assets/nightly`, the
      `.icon` bundles) with TREYAM artwork.
- [ ] Replace the `T3Wordmark` component and any inline T3 logo SVGs in `apps/web`,
      `apps/desktop`, `apps/mobile`, `apps/marketing`.
- [ ] Replace the user-visible product name "T3 Code" (863 files, most in docs and UI strings,
      including `apps/web` i18n catalogs).
- [ ] Replace "T3 Connect" (273 files) with the TREYAM Hub naming; the relay itself is replaced
      by the Hub in milestone M2.
- [ ] Replace app identifiers `com.t3tools.*` (116 files): iOS bundle id, Android package,
      Electron `appId`, deep-link schemes.
- [ ] Remove or replace links to `t3.codes` / `app.t3.codes` (146 files), the upstream Discord,
      App Store and Play Store listings.
- [ ] Rename packaging: `packaging/aur/t3code-*`, npm launcher `scripts/npm-launcher/t3.mjs`,
      CLI binary name `t3`.
- [ ] Remove `apps/marketing` or rewrite it for TREYAM.

## Non-blocking (internal names, do gradually)

- [ ] Workspace package scope `@t3tools/*` (5,321 files). Mechanical rename to `@treyam/*`;
      do it in one dedicated PR to keep diffs reviewable.
- [ ] Internal identifiers `t3code` (1,223 files), `T3*` native module names in
      `apps/mobile-nitro/Modules`, `t3.json` project file name (keep reading it for
      compatibility), `refs/t3/` checkpoint refs, `.t3` home directory.
- [ ] `oxlint-plugin-t3code`, `skills/t3-workflows`, `.agents/skills/test-t3-*`.

## Keep

- `LICENSE` (upstream MIT notice must stay), `TRADEMARK.md` (kept for reference), `NOTICE.md`.
- Plain-text factual attribution: "An unofficial fork based on the T3 Code source code."
