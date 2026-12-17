import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { TreyamProjectFile } from "@treyam/contracts";

import { fromLenientJson } from "./schemaJson.ts";

export const TreyamProjectFileFromJson = fromLenientJson(TreyamProjectFile);

const decodeTreyamProjectFile = Schema.decodeExit(TreyamProjectFileFromJson);

export function parseTreyamProjectFile(contents: string): TreyamProjectFile | null {
  const decoded = decodeTreyamProjectFile(contents);
  return Exit.isSuccess(decoded) ? decoded.value : null;
}
