import { AgentFeedbackKind, AgentFeedbackTrace } from "@treyam/contracts";
import { resolveTreyamMcpToolId } from "@treyam/shared/treyamMcpToolPresentation";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

// Code points, as the scrubber caps them, so a valid input stays a valid report after redaction.
const FeedbackText = Schema.String.check(Schema.isMaxCodePoints(300));

/** Turns the outline of a requested report covers at least. */
export const FEEDBACK_TRACE_TURNS = 5;

const reportFields = {
  kind: AgentFeedbackKind,
  subject: Schema.String.annotate({
    description: "TREYAM tool name, `treyam` command, or `general`.",
  }),
  expected: FeedbackText,
  actual: FeedbackText,
  workaround: FeedbackText.annotate({ description: "What you did instead, or empty." }),
  // Annotate before the default: an annotation after it never reaches the JSON schema.
  userRequested: Schema.Boolean.annotate({ description: "The user asked for this report." }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
  ),
};

export const FeedbackInput = Schema.Struct({
  ...reportFields,
  turns: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
    .annotate({
      description: "How many recent turns, counting this one, the problem spans.",
    })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(1))),
});

export const FeedbackTrace = AgentFeedbackTrace;
export type FeedbackTrace = AgentFeedbackTrace;

const storedFields = {
  id: Schema.String,
  threadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  source: Schema.Literals(["mcp", "cli"]),
  sent: Schema.Boolean,
};

export const FeedbackReport = Schema.Struct({
  ...reportFields,
  ...storedFields,
  trace: Schema.NullOr(FeedbackTrace),
});

export const automaticFeedbackNote = (sent: boolean) =>
  sent
    ? "Queued metadata for delivery, including kind and subject. The report text (expected, actual, workaround), threadId, id and createdAt stayed local. No conversation was sent."
    : "Saved locally. Nothing was sent.";

/** The local report and delivery status for automatic feedback. */
export const FeedbackSubmitResult = Schema.Struct({
  ...reportFields,
  ...storedFields,
  note: Schema.optionalKey(Schema.String),
  trace: Schema.NullOr(FeedbackTrace.mapFields(Struct.omit(["entries"]))),
});

export const FEEDBACK_AWAITING_APPROVAL_NOTE =
  "The user sees this report in a card and chooses there whether to send it and whether to include the conversation. Nothing is sent until they do, and you will not learn their choice. Do not wait for it or send it another way. Call again only if the user asks to change it; that shows a new card.";

/** What `treyam_feedback` answers for a requested report: shown to the user, not yet sent. */
export const FeedbackAwaitingApproval = Schema.Struct({
  status: Schema.Literal("awaiting_approval"),
  note: Schema.String,
});
export type FeedbackAwaitingApproval = typeof FeedbackAwaitingApproval.Type;

export const FEEDBACK_OFF_MESSAGE =
  "Agent feedback is off. Turn it on in TREYAM under Settings > Labs, then try again.";

export class FeedbackOffError extends Schema.TaggedError<FeedbackOffError>()(
  "FeedbackOffError",
  {},
) {
  override get message() {
    return FEEDBACK_OFF_MESSAGE;
  }
}

export type FeedbackSource = "mcp" | "cli";

// Requested reports count when their card is shown, unprompted ones when stored.
export const MAX_REPORTS_PER_TURN = 3;
// Reports from no turn, such as `treyam feedback`, have no turn to count in.
export const MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR = 10;

// One machine sends a problem (a subject and the failed call it follows) once in this long, so a
// day's reports of a problem count machines. Repeats are kept here and not sent.
export const REPEAT_REPORT_WINDOW_HOURS = 24;

export class FeedbackLimitError extends Schema.TaggedError<FeedbackLimitError>()(
  "FeedbackLimitError",
  { scope: Schema.Literals(["turn", "hour", "cards"]) },
) {
  override get message() {
    switch (this.scope) {
      case "turn":
        return `This turn already sent ${MAX_REPORTS_PER_TURN} agent feedback reports; nothing was sent.`;
      case "cards":
        return `This turn already showed the user ${MAX_REPORTS_PER_TURN} agent feedback reports to approve; nothing was shown.`;
      case "hour":
        return `This machine already sent ${MAX_REPORTS_OUTSIDE_TURNS_PER_HOUR} agent feedback reports outside a turn in the last hour; nothing was sent.`;
    }
  }
}

export class FeedbackNotRequestedError extends Schema.TaggedError<FeedbackNotRequestedError>()(
  "FeedbackNotRequestedError",
  { source: Schema.Literals(["mcp", "cli"]) },
) {
  override get message() {
    return this.source === "cli"
      ? "Agent feedback is set to When I ask: ask your agent in a thread to send it, so you can approve what is sent."
      : "Agent feedback is set to When I ask: send a report only when the user asks for one.";
  }
}

export class FeedbackStorageError extends Schema.TaggedError<FeedbackStorageError>()(
  "FeedbackStorageError",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "Could not save agent feedback.";
  }
}

/** The MCP client label `treyam feedback` signs in with, so its reports count as `cli`. */
export const FEEDBACK_CLI_CLIENT_LABEL = "treyam feedback cli";

/** Listed `treyam` command paths a report may name. */
const TREYAM_CLI_COMMANDS: ReadonlyArray<string> = [
  "treyam",
  "treyam help",
  "treyam serve",
  "treyam app",
  "treyam pair",
  "treyam auth",
  "treyam auth connect-device",
  "treyam auth connect-device approve",
  "treyam auth connect-device list",
  "treyam auth connect-device revoke",
  "treyam auth pairing",
  "treyam auth pairing create",
  "treyam auth pairing list",
  "treyam auth pairing revoke",
  "treyam auth session",
  "treyam auth session issue",
  "treyam auth session list",
  "treyam auth session revoke",
  "treyam environment",
  "treyam environment name",
  "treyam environment link",
  "treyam environment list",
  "treyam environment unlink",
  "treyam mcp",
  "treyam mcp url",
  "treyam hub",
  "treyam hub pair",
  "treyam hub status",
  "treyam hub forget",
  "treyam browser",
  "treyam browser open",
  "treyam browser setup",
  "treyam project",
  "treyam project add",
  "treyam project remove",
  "treyam project rename",
  "treyam thread",
  "treyam thread list",
  "treyam thread start",
  "treyam thread send",
  "treyam thread show",
  "treyam thread configure",
  "treyam feedback",
  "treyam feedback list",
  "treyam workflow",
  "treyam workflow start",
  "treyam workflow list",
  "treyam workflow show",
  "treyam workflow resume",
  "treyam workflow cancel",
  "treyam workflow signal",
  "treyam workflow withdraw",
  "treyam workflow questions",
  "treyam workflow hooks",
  "treyam workflow store",
  "treyam workflow store list",
  "treyam workflow store set",
  "treyam workflow store delete",
  "treyam up",
  "treyam status",
  "treyam service",
  "treyam service install",
  "treyam service restart",
  "treyam service uninstall",
  "treyam service status",
  "treyam service protect",
  "treyam update",
  "treyam install",
  "treyam uninstall",
  "treyam theme",
  "treyam theme set",
  "treyam theme clear",
  "treyam theme show",
  "treyam trace",
  "treyam trace summary",
  "treyam doctor",
  "treyam policy",
  "treyam policy show",
  "treyam policy check",
  "treyam policy templates",
  "treyam policy settings",
  "treyam triage",
  "treyam connect",
  "treyam connect link",
  "treyam connect login",
  "treyam connect logout",
  "treyam connect publish",
  "treyam connect request",
  "treyam connect request status",
  "treyam connect request cancel",
  "treyam connect status",
  "treyam connect unlink",
];

export type FeedbackInput = typeof FeedbackInput.Type;
export type FeedbackReport = typeof FeedbackReport.Type;

// The shared resolver knows the presented tools; the prefix covers the rest, such as these.
// Codex also registers `treyam-direct` for TREYAM tools it keeps out of Code Mode.
const TREYAM_PREFIX = /^(?:mcp[-_]{1,2})?(?:t3[-_]?code|treyam)(?:[-_]direct)?(?:_{1,2}|[.:/])/iu;

/** The bare name of a registered TREYAM tool however a provider prefixed it, else undefined. */
export const resolveTreyamToolName = (name: string, toolNames: ReadonlyArray<string>) => {
  const tool = resolveTreyamMcpToolId(name) ?? name.replace(TREYAM_PREFIX, "");
  if (toolNames.includes(tool)) return tool;
  // OpenCode 2 prefixes tools with `treyam-<thread>_`, underscores and all: the longest name wins.
  if (!/^treyam-/iu.test(name)) return undefined;
  return toolNames
    .filter((candidate) => name.endsWith(`_${candidate}`))
    .toSorted((a, b) => b.length - a.length)[0];
};

/**
 * The stored subject: a TREYAM tool, a `treyam` command, or `general` for anything else. An agent names
 * what it had trouble with, such as a bundled CLI; refusing that loses the report, and storing it
 * would send its free text.
 */
export const resolveFeedbackSubject = (value: string, toolNames: ReadonlyArray<string>) => {
  const subject = value.trim();
  if (TREYAM_CLI_COMMANDS.includes(subject)) return subject;
  return resolveTreyamToolName(subject, toolNames) ?? "general";
};
