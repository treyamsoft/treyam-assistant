import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@treyam/client-runtime/state/runtime";
import { errorDisplayMessage } from "@treyam/client-runtime/errors";
import type { EnvironmentThreadShell } from "@treyam/client-runtime/state/shell";
import { AuthOrchestrationOperateScope, PROJECT_CHAT_TAG } from "@treyam/contracts";
import * as Haptics from "expo-haptics";
import { getMessages, msg } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentProjects } from "../../state/projects";
import { readEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";

/** Whether the thread is its project's chat, or undefined outside a real project or for a subagent. */
export function projectChatState(thread: EnvironmentThreadShell): boolean | undefined {
  if (thread.lineage.relationshipToParent === "subagent") return undefined;
  const project = appAtomRegistry.get(
    environmentProjects.projectAtom({
      environmentId: thread.environmentId,
      projectId: thread.projectId,
    }),
  );
  if (!project || project.isScratch === true) return undefined;
  return thread.source.tags?.includes(PROJECT_CHAT_TAG) === true;
}

/** A project has one chat: choosing a thread clears the others this device knows of, and pins it. */
export async function setProjectChat(thread: EnvironmentThreadShell, on: boolean): Promise<void> {
  const m = await getMessages();
  const title = m(msg("Failed to change the project chat"));
  if (!readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope)) {
    Dialog.alert(title, m(msg("This connection cannot change threads.")));
    return;
  }
  void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  const setTag = (threadId: EnvironmentThreadShell["id"], tagged: boolean) =>
    runAtomCommand(
      appAtomRegistry,
      threadEnvironment.setTag,
      { environmentId: thread.environmentId, input: { threadId, tag: PROJECT_CHAT_TAG, tagged } },
      { reportFailure: false },
    );
  if (on) {
    const snapshot = appAtomRegistry.get(threadEnvironment.snapshotAtom(thread.environmentId));
    for (const other of snapshot?.threads ?? []) {
      if (
        other.id !== thread.id &&
        other.projectId === thread.projectId &&
        other.tags?.includes(PROJECT_CHAT_TAG) === true
      ) {
        await setTag(other.id, false);
      }
    }
  }
  const result = await setTag(thread.id, on);
  if (result._tag === "Failure") {
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(title, errorDisplayMessage(error, m) ?? m(msg("Try again.")));
    }
    return;
  }
  if (on && thread.pinnedAt == null) {
    await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.pin,
      { environmentId: thread.environmentId, input: { threadId: thread.id } },
      { reportFailure: false },
    );
  }
}
