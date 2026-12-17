import { describe, expect, it, vi } from "vite-plus/test";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@treyam/contracts";
import { mSource } from "gt-i18n";
import type { Nodes } from "mdast";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { M } from "gt-i18n";

import {
  formatThreadLink,
  guessThreadLinkRef,
  hostedThreadLink,
  parseThreadLinkHref,
  replaceThreadLinks,
  threadLinkCandidates,
  threadLinkLabelText,
  threadLinkRefs,
} from "./threadLinks.ts";
import { parseMarkdownWithMath } from "./markdownMath.ts";
import { relabelThreadLinks } from "./threadLinksCopy.ts";

const ref = (environmentId: string, threadId = "chat-1") => ({
  environmentId: EnvironmentId.make(environmentId),
  threadId: ThreadId.make(threadId),
});
const v1 = (threadId: string) => ({ environmentId: null, threadId: ThreadId.make(threadId) });
const local = EnvironmentId.make("local");
const titlesIn =
  (titles: Record<string, Record<string, string>>) =>
  ({ environmentId, threadId }: ScopedThreadRef) =>
    titles[environmentId]?.[threadId];
const japanese: M = (encodedMsg, options) => {
  const english = mSource(encodedMsg, options);
  return (
    english === "Thread no longer available" ? "スレッドは利用できなくなりました" : english
  ) as typeof english;
};

describe("thread link destinations", () => {
  it("names a v1 link's thread in the message's environment, as written and then decoded", () => {
    expect(threadLinkCandidates(v1("provider%3A1"), local)).toEqual([
      ref("local", "provider%3A1"),
      ref("local", "provider:1"),
    ]);
  });

  it("opens a v2 link only in its own environment", () => {
    const there = ref("there", "a%3A1");
    expect(threadLinkCandidates(there, local)).toEqual([there, ref("there", "a:1")]);
    expect(guessThreadLinkRef(there, [ref("elsewhere", "a%3A1"), ref("elsewhere", "a:1")])).toBe(
      null,
    );
  });
});

describe("thread links", () => {
  it("takes the ids verbatim, percent escapes included", () => {
    expect(parseThreadLinkHref("treyam-thread://v1/mcp:1234")).toEqual(v1("mcp:1234"));
    expect(parseThreadLinkHref("treyam-thread://v1/thread:delegated-task:mcp%3A1")).toEqual(
      v1("thread:delegated-task:mcp%3A1"),
    );
    expect(parseThreadLinkHref("treyam-thread://v2/env-1/thread:a/b%3A1")).toEqual(
      ref("env-1", "thread:a/b%3A1"),
    );
  });

  it("rejects other links and an empty id", () => {
    expect(parseThreadLinkHref("https://treyam.in")).toBeNull();
    expect(parseThreadLinkHref("treyam-thread://v1/")).toBeNull();
    expect(parseThreadLinkHref("treyam-thread://v1/ ")).toBeNull();
    expect(parseThreadLinkHref("treyam-thread://v2/env-1")).toBeNull();
    expect(parseThreadLinkHref("treyam-thread://v2/env-1/")).toBeNull();
    expect(parseThreadLinkHref("treyam-thread://v2//chat-1")).toBeNull();
  });

  it("titles a v2 link from its own environment and writes it with that title", () => {
    const title = titlesIn({ local: { t1: "Here" }, there: { t1: "There" } });
    expect(
      relabelThreadLinks(
        "<treyam-thread://v2/there/t1> and [old](treyam-thread://v2/local/t1)",
        local,
        title,
      ),
    ).toBe("[There](treyam-thread://v2/there/t1) and [Here](treyam-thread://v2/local/t1)");
  });

  it("turns a v2 link it cannot resolve into plain text, never the raw link", () => {
    expect(
      relabelThreadLinks(
        "<treyam-thread://v2/there/t1>, <treyam-thread://v2/local/t1>, [Old title](treyam-thread://v2/there/t1)",
        local,
        () => undefined,
      ),
    ).toBe("Thread on another machine, Thread no longer available, Old title");
    expect(relabelThreadLinks("[Old](treyam-thread://v1/t1)", local, () => undefined)).toBe(
      "[Old](treyam-thread://v1/t1)",
    );
    expect(
      relabelThreadLinks("See <treyam-thread://v1/gone>", local, () => undefined, japanese),
    ).toBe("See スレッドは利用できなくなりました");
  });

  it("shows a title with square brackets as written", () => {
    const relabeled = relabelThreadLinks(
      "See <treyam-thread://v2/local/t1>",
      local,
      () => "[Project] Set up API key",
    );
    const text = (node: Nodes): string =>
      "value" in node ? node.value : "children" in node ? node.children.map(text).join("") : "";
    const links: string[] = [];
    const visit = (node: Nodes) => {
      if (node.type === "link") links.push(text(node));
      else if ("children" in node) node.children.forEach(visit);
    };
    visit(unified().use(remarkParse).parse(relabeled));
    expect(links).toEqual(["[Project] Set up API key"]);
  });

  it("leaves links inside code spans and fences as written", () => {
    const markdown = [
      "Live [old](treyam-thread://v1/t1), literal `[old](treyam-thread://v1/t1)`.",
      "```md",
      "<treyam-thread://v2/local/t1>",
      "```",
      "After <treyam-thread://v2/local/t1>",
    ].join("\n");
    expect(relabelThreadLinks(markdown, local, () => "New")).toBe(
      [
        "Live [New](treyam-thread://v1/t1), literal `[old](treyam-thread://v1/t1)`.",
        "```md",
        "<treyam-thread://v2/local/t1>",
        "```",
        "After [New](treyam-thread://v2/local/t1)",
      ].join("\n"),
    );
    const nested = [
      "> > ```md",
      ">> <treyam-thread://v2/local/t1>",
      ">>```",
      "> > <treyam-thread://v2/local/t1>",
    ];
    expect(relabelThreadLinks(nested.join("\n"), local, () => "New")).toBe(
      [...nested.slice(0, 3), "> > [New](treyam-thread://v2/local/t1)"].join("\n"),
    );
    const deepNested = "> > > > > ```\n> > > > > <treyam-thread://v2/local/t1> ```";
    expect(relabelThreadLinks(deepNested, local, () => "New")).toBe(deepNested);
    const labels: Array<string | undefined> = [];
    const separated = "[Label\u2028> > example](treyam-thread://v1/t1)";
    expect(replaceThreadLinks(separated, (_link, label) => void labels.push(label))).toBe(
      separated,
    );
    expect(labels).toEqual(["Label\u2028> > example"]);
    for (const escaped of [
      "\\``<treyam-thread://v2/env-1/t1>`",
      "\\```<treyam-thread://v2/env-1/t1>``",
    ]) {
      expect(threadLinkRefs(escaped, local)).toEqual([]);
    }
    const indented = "    <treyam-thread://v2/local/demo>\n\nSee <treyam-thread://v2/local/prose>";
    expect(threadLinkRefs(indented, local)).toEqual([ref("local", "prose")]);
    expect(relabelThreadLinks(indented, local, () => "New")).toBe(
      "    <treyam-thread://v2/local/demo>\n\nSee [New](treyam-thread://v2/local/prose)",
    );
    expect(relabelThreadLinks("\t<treyam-thread://v2/local/demo>", local, () => "New")).toBe(
      "\t<treyam-thread://v2/local/demo>",
    );
    expect(relabelThreadLinks(">     <treyam-thread://v2/local/demo>", local, () => "New")).toBe(
      ">     <treyam-thread://v2/local/demo>",
    );
    expect(
      relabelThreadLinks("Intro\n    <treyam-thread://v2/local/prose>", local, () => "New"),
    ).toBe("Intro\n    [New](treyam-thread://v2/local/prose)");
    for (const eol of ["\n", "\r\n", "\r"]) {
      const unclosed = `Open \`tick${eol}${eol}See <treyam-thread://v2/local/t1> \``;
      expect(threadLinkRefs(unclosed, local)).toEqual([ref("local", "t1")]);
      const closed = `Open \`tick${eol}See <treyam-thread://v2/local/t1> \``;
      expect(threadLinkRefs(closed, local)).toEqual([]);
    }
    // Code spans and autolinks bind tighter than link brackets.
    for (const literal of [
      "See [label `](treyam-thread://v2/local/t1)`",
      "[see <https://example.com/a](treyam-thread://v2/local/t1)>",
    ]) {
      expect(relabelThreadLinks(literal, local, () => "New")).toBe(literal);
    }
    expect(
      relabelThreadLinks(
        "Note [x `a](b)` see <treyam-thread://v2/local/t1> in `src/app.ts`",
        local,
        () => "New",
      ),
    ).toBe("Note [x `a](b)` see [New](treyam-thread://v2/local/t1) in `src/app.ts`");
  });

  it("lists the threads a message's links can name, outside code", () => {
    expect(
      threadLinkRefs(
        "<treyam-thread://v2/there/t1> [a](treyam-thread://v1/t%3A2) `<treyam-thread://v2/code/t3>`",
        local,
      ),
    ).toEqual([ref("there", "t1"), ref("local", "t%3A2"), ref("local", "t:2")]);
  });

  it("lists a message's thread links on runtimes whose matchAll omits named groups, such as Hermes", () => {
    const matchAll = String.prototype.matchAll;
    using _hermes = vi.spyOn(String.prototype, "matchAll").mockImplementation(function (
      this: string,
      regexp: RegExp,
    ) {
      return matchAll.call(this, regexp).map((match) => {
        delete match.groups;
        return match;
      });
    });
    expect(
      threadLinkRefs("<treyam-thread://v2/local/t1> [a](treyam-thread://v2/there/t2)", local),
    ).toEqual([ref("local", "t1"), ref("there", "t2")]);
  });

  it("keeps a title's backslashes and markup characters as written", () => {
    const title = String.raw`C:\*draft [x] snake\_case *em* C:\draft*notes*&copy;[x]`;
    const link = String.raw`[C:&#92;&#42;draft \[x\] snake\\\_case \*em\* C:&#92;draft&#42;notes&#42;&#38;copy;&#91;x&#93;](treyam-thread://v2/there/t1)`;
    expect(formatThreadLink(ref("there", "t1"), title)).toBe(link);
    expect(threadLinkLabelText(link.slice(1, link.indexOf("](")))).toBe(title);
    expect(threadLinkRefs(link, local)).toEqual([ref("there", "t1")]);
    expect(relabelThreadLinks("<treyam-thread://v2/there/t1>", local, () => title)).toBe(link);
    expect(relabelThreadLinks(link, local, () => title)).toBe(link);
  });

  it("keeps a title's pipes and dollar signs literal in a table cell with math on", () => {
    const title = "Audit | Fix $x + 1$ bug";
    const link = formatThreadLink(ref("there", "t1"), title);
    const table = parseMarkdownWithMath(`| Thread | Status |\n| --- | --- |\n| ${link} | done |`);
    expect(table.children[0]).toMatchObject({
      type: "table",
      children: [
        {},
        {
          children: [
            { children: [{ type: "link", children: [{ type: "text", value: title }] }] },
            { children: [{ type: "text", value: "done" }] },
          ],
        },
      ],
    });
    expect(threadLinkLabelText(link.slice(1, link.indexOf("](")))).toBe(title);
  });

  it("keeps a link whose title ends a drive path with a backslash", () => {
    for (const title of ["C:\\draft\\", "C:\\", "C:\\*draft\\"]) {
      const link = relabelThreadLinks("<treyam-thread://v2/there/t1>", local, () => title);
      expect(threadLinkRefs(link, local)).toEqual([ref("there", "t1")]);
      expect(threadLinkLabelText(link.slice(1, link.lastIndexOf("](")))).toBe(title);
    }
  });

  it("escapes a written label once when it stands in for the title", () => {
    const written = String.raw`[\*draft\* \[Data\] back\\slash](treyam-thread://v2/there/t1)`;
    expect(relabelThreadLinks(written, local, (_ref, label) => label)).toBe(written);
    expect(relabelThreadLinks(written, local, () => "")).toBe(written);
  });

  it("reads a written label as the text it shows when it stands in for the title", () => {
    const title = (_ref: ScopedThreadRef, label: string | undefined) => label;
    expect(
      relabelThreadLinks("[R&amp;D *notes* `v2`](treyam-thread://v2/there/t1)", local, title),
    ).toBe("[R\\&D notes v2](treyam-thread://v2/there/t1)");
    expect(relabelThreadLinks("[# Plan](treyam-thread://v2/there/t1)", local, title)).toBe(
      "[# Plan](treyam-thread://v2/there/t1)",
    );
    expect(relabelThreadLinks("[first\\\nsecond](treyam-thread://v2/there/t1)", local, title)).toBe(
      "[first second](treyam-thread://v2/there/t1)",
    );
    expect(
      relabelThreadLinks("[![Logo](logo.png)](treyam-thread://v2/there/t1)", local, title),
    ).toBe("[Logo](treyam-thread://v2/there/t1)");
  });

  it("writes a titleless autolink that opens that exact thread", () => {
    const link = formatThreadLink(ref("env-1", "thread:delegated-task:mcp%3A1"));
    expect(link).toBe("<treyam-thread://v2/env-1/thread:delegated-task:mcp%3A1>");
    expect(parseThreadLinkHref(link.slice(1, -1))).toEqual(
      ref("env-1", "thread:delegated-task:mcp%3A1"),
    );
  });
});

describe("hosted thread links", () => {
  it("reads either thread route on an app origin, and nothing else there", () => {
    const origins = ["https://treyam.example.com:8443"];
    const thread = { environmentId: "env-1", threadId: "thread-1", hosted: true };
    for (const path of ["/threads/env-1/thread-1", "/env-1/thread-1"]) {
      expect(parseThreadLinkHref(`https://treyam.example.com:8443${path}`, origins)).toEqual(
        thread,
      );
      expect(parseThreadLinkHref(`https://treyam.example.com:8443${path}`)).toBeNull();
      expect(parseThreadLinkHref(`https://treyam.example.com:9443${path}`, origins)).toBeNull();
      expect(parseThreadLinkHref(`https://treyam.example.com:8443${path}?x=1`, origins)).toBeNull();
    }
    for (const path of ["/api/environment", "/settings/about", "/draft/draft-1", "/a/b/c"]) {
      expect(parseThreadLinkHref(`https://treyam.example.com:8443${path}`, origins)).toBeNull();
    }
  });

  it("escapes every id character a sentence or path could claim, and reads it back", () => {
    const thread = ref("env.1", "thread:delegated/mcp%3A1.");
    const link = hostedThreadLink(thread);
    expect(link).toBe("https://app.treyam.in/threads/env%2E1/thread%3Adelegated%2Fmcp%253A1%2E");
    expect(parseThreadLinkHref(link)).toEqual({ ...thread, hosted: true });
    expect(hostedThreadLink(thread, "https://preview.treyam.in/")).toMatch(
      /^https:\/\/preview\.treyam\.codes\/threads\//,
    );

    const literal = ref("local", "task%3A1");
    const literalUrl = hostedThreadLink(literal);
    expect(literalUrl).toBe("https://app.treyam.in/threads/local/task%253A1");
    expect(threadLinkCandidates(parseThreadLinkHref(literalUrl)!, local)).toEqual([literal]);
    expect(threadLinkRefs(literalUrl, local)).toEqual([literal]);
    expect(relabelThreadLinks(literalUrl, local, titlesIn({ local: { "task:1": "Other" } }))).toBe(
      "Thread no longer available",
    );
    expect(
      relabelThreadLinks(
        literalUrl,
        local,
        titlesIn({ local: { "task%3A1": "Literal", "task:1": "Other" } }),
      ),
    ).toBe("[Literal](treyam-thread://v2/local/task%3A1)");
  });

  it("reads only a bare thread path on the hosted app", () => {
    expect(parseThreadLinkHref("https://app.treyam.in/threads/env-1/thread-1")).toEqual({
      ...ref("env-1", "thread-1"),
      hosted: true,
    });
    expect(parseThreadLinkHref("https://app.treyam.in/threads/env.1/task.foo")).toEqual({
      ...ref("env.1", "task.foo"),
      hosted: true,
    });
    expect(parseThreadLinkHref("https://app.treyam.in/threads/local/task.")).toBeNull();
    expect(
      parseThreadLinkHref("https://app.treyam.in/threads/env-1/thread-1?prompt=go"),
    ).toBeNull();
    expect(parseThreadLinkHref("https://app.treyam.in/threads/env-1/thread-1/extra")).toBeNull();
    expect(parseThreadLinkHref("https://app.treyam.in/threads/env-1")).toBeNull();
    expect(parseThreadLinkHref("https://app.treyam.in/env-1/thread-1")).toBeNull();
    expect(parseThreadLinkHref("https://evil.test/threads/env-1/thread-1")).toBeNull();
  });

  it("titles hosted links in every Markdown form and writes them as v2 links", () => {
    const title = titlesIn({ there: { t1: "There" }, local: { "task.foo": "Dotted" } });
    expect(
      relabelThreadLinks(
        [
          "See https://app.treyam.in/threads/there/t1.",
          "See https://app.treyam.in/threads/local/task.foo.",
          "Did you check https://app.treyam.in/threads/there/t1?",
          "(https://app.treyam.in/threads/there/t1?)",
          "https://app.treyam.in/threads/there/t1?.x",
          "[old](https://app.treyam.in/threads/there/t1)",
          "<https://app.treyam.in/threads/there/t1>",
          "`https://app.treyam.in/threads/there/t1`",
          "https://app.treyam.in/threads/there/t1?prompt=go",
          "https://app.treyam.in/threads/local/task.foo?prompt=go",
          "https://app.treyam.in/threads/local/task.foo/extra",
          "https://app.treyam.in/threads/local/mcp:launch:1234",
          "https://app.treyam.in/threads/there/t1+extra https://app.treyam.in/threads/there/t1&a=1",
          "https://app.treyam.in/threads/there/t1;v=2 https://app.treyam.in/threads/there/t1!v2",
          "[https://app.treyam.in/threads/there/t1] https://app.treyam.in/threads/there/t1。",
          'https://app.treyam.in/threads/there/t1&amp; https://app.treyam.in/threads/there/t1<a title="https://app.treyam.in/threads/there/t1">x</a>',
          "“https://app.treyam.in/threads/there/t1” https://app.treyam.in/threads/there/t1’s https://app.treyam.in/threads/there/t1… https://app.treyam.in/threads/there/t1🎉",
        ].join("\n"),
        local,
        title,
      ),
    ).toBe(
      [
        "See [There](treyam-thread://v2/there/t1).",
        "See [Dotted](treyam-thread://v2/local/task.foo).",
        "Did you check [There](treyam-thread://v2/there/t1)?",
        "([There](treyam-thread://v2/there/t1)?)",
        "https://app.treyam.in/threads/there/t1?.x",
        "[There](treyam-thread://v2/there/t1)",
        "[There](treyam-thread://v2/there/t1)",
        "`https://app.treyam.in/threads/there/t1`",
        "https://app.treyam.in/threads/there/t1?prompt=go",
        "https://app.treyam.in/threads/local/task.foo?prompt=go",
        "https://app.treyam.in/threads/local/task.foo/extra",
        "https://app.treyam.in/threads/local/mcp:launch:1234",
        "https://app.treyam.in/threads/there/t1+extra https://app.treyam.in/threads/there/t1&a=1",
        "https://app.treyam.in/threads/there/t1;v=2 https://app.treyam.in/threads/there/t1!v2",
        "[[There](treyam-thread://v2/there/t1)] [There](treyam-thread://v2/there/t1)。",
        '[There](treyam-thread://v2/there/t1)&amp; [There](treyam-thread://v2/there/t1)<a title="https://app.treyam.in/threads/there/t1">x</a>',
        "“[There](treyam-thread://v2/there/t1)” [There](treyam-thread://v2/there/t1)’s [There](treyam-thread://v2/there/t1)… [There](treyam-thread://v2/there/t1)🎉",
      ].join("\n"),
    );
    expect(
      relabelThreadLinks("https://app.treyam.in/threads/there/t1", local, () => undefined),
    ).toBe("Thread on another machine");
    expect(threadLinkRefs("Open https://app.treyam.in/threads/there/t%3A1", local)).toEqual([
      ref("there", "t:1"),
    ]);
    expect(threadLinkRefs("https://app.treyam.in/threads/local/task.foo", local)).toEqual([
      ref("local", "task.foo"),
    ]);
    expect(threadLinkRefs("|a|\n|-|\n|https://app.treyam.in/threads/local/t1|", local)).toEqual([
      ref("local", "t1"),
    ]);
    expect(threadLinkRefs("https://app.treyam.in/threads/local/task.foo?prompt=go", local)).toEqual(
      [],
    );
  });
});
