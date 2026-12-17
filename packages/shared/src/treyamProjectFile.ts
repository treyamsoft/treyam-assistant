import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { TreyamProjectFile, TREYAM_PROJECT_FILE_SCHEMA_URL } from "@treyam/contracts";

import { fromLenientJson } from "./schemaJson.ts";

export const TreyamProjectFileFromJson = fromLenientJson(TreyamProjectFile);

const decodeTreyamProjectFile = Schema.decodeExit(TreyamProjectFileFromJson);

export function parseTreyamProjectFile(contents: string): TreyamProjectFile | null {
  const decoded = decodeTreyamProjectFile(contents);
  return Exit.isSuccess(decoded) ? decoded.value : null;
}

export function buildTreyamProjectFileJsonSchema(): Record<string, unknown> {
  const document = Schema.toJsonSchemaDocument(TreyamProjectFile, { onExcessProperty: "error" });
  const jsonSchema: Record<string, unknown> = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: TREYAM_PROJECT_FILE_SCHEMA_URL,
    ...document.schema,
  };
  if (document.definitions && Object.keys(document.definitions).length > 0) {
    jsonSchema.$defs = document.definitions;
  }
  return jsonSchema;
}
