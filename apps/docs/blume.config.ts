import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { defineConfig } from "blume";

const DOCS_ROOT = NodePath.resolve(import.meta.dirname, "../../docs/user");

// The sidebar follows the "Documentation index" section of README.md.
function sidebarFromReadme() {
  const readme = NodeFS.readFileSync(NodePath.join(DOCS_ROOT, "README.md"), "utf8");
  const groups: { label: string; items: string[] }[] = [];
  let inIndex = false;
  for (const rawLine of readme.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^##\s+Documentation index$/i.test(line)) {
      inIndex = true;
      continue;
    }
    if (!inIndex) continue;
    if (/^##\s/.test(line)) break;
    const heading = /^###\s+(.+)$/.exec(line);
    if (heading?.[1]) {
      groups.push({ label: heading[1], items: [] });
      continue;
    }
    const slug = /^-\s+\[[^\]]+\]\(\.\/([^)#]+)\.md/.exec(line)?.[1];
    if (slug) groups.at(-1)?.items.push(`/${slug}`);
  }
  return ["/", ...groups];
}

export default defineConfig({
  title: "TREYAM Docs",
  description:
    "How to install, use, and run TREYAM, the open-source control plane for coding agents.",
  logo: { image: "/logo.svg", text: "Code", href: "https://treyam.in" },
  github: { owner: "treyamsoft", repo: "treyam-assistant", dir: "apps/docs" },
  theme: { mode: "dark", toggle: false },
  content: { root: DOCS_ROOT },
  navigation: {
    sidebar: sidebarFromReadme(),
    actions: [{ href: "https://treyam.in/download", label: "Download" }],
    // The footer lists GitHub as a text link, like treyam.in.
    repo: false,
  },
  // Mirrors the treyam.in footer in apps/marketing/src/layouts/Layout.astro.
  footer: {
    copyright: `© ${new Date().getFullYear()} TREYAM · MIT licensed`,
    links: [
      { label: "GitHub", href: "https://github.com/treyamsoft/treyam-assistant" },
      { label: "Discord", href: "https://discord.gg/jn4EGJjrvv" },
      { label: "Download", href: "https://treyam.in/download" },
      {
        label: "iOS app",
        href: "https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824",
      },
      {
        label: "Android app",
        href: "https://play.google.com/store/apps/details?id=com.treyam.assistant",
      },
      { label: "Terms", href: "https://treyam.in/terms-of-service" },
      { label: "Privacy", href: "https://treyam.in/privacy-policy" },
      { label: "Security", href: "https://treyam.in/security-policy" },
    ],
  },
  ai: { openInChat: false },
  feedback: false,
  // apps/marketing serves the site-wide robots.txt.
  seo: { robots: false },
  // Served from apps/marketing's output at treyam.in/docs.
  deployment: { site: "https://treyam.in", base: "/docs" },
});
