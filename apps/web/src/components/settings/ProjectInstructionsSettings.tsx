import { useGT } from "gt-react";
import { useRef } from "react";

import { Textarea } from "../ui/textarea";
import { SettingsRow, SettingResetButton } from "./settingsLayout";
import { useSettingsScope } from "./SettingsScopeContext";
import { useSearchableSetting } from "./settingsSearch";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "./useScopedSettings";

export function ProjectInstructionsSettings() {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const settings = useScopedSettings();
  const { scope, targets } = useSettingsScope();
  const scopeKey = targets.map((target) => `${target.environmentId}:${target.projectId}`).join(",");
  const edited = useRef(false);
  const updateSettings = useUpdateScopedSettings();
  const mixed = useScopedSettingsMixed(["projectInstructions"]);

  return (
    <SettingsRow
      serverScoped
      settingKeys={["projectInstructions"]}
      {...searchableSetting("project-instructions")}
      description={
        scope.kind === "project" || scope.kind === "checkout"
          ? gt`Every agent in this project's threads reads these, on every provider.`
          : gt`Every agent thread reads these, on every provider. A project's own instructions replace them.`
      }
      resetAction={
        mixed || settings.projectInstructions !== "" ? (
          <SettingResetButton
            ariaLabel={gt`Reset project instructions to default`}
            onClick={() => updateSettings({ projectInstructions: "" })}
          />
        ) : null
      }
    >
      <div className="mt-3 max-w-2xl pb-3.5">
        <Textarea
          key={`${scopeKey}:${mixed}:${settings.projectInstructions}`}
          dir="auto"
          aria-label={gt`Project instructions`}
          onChange={() => {
            edited.current = true;
          }}
          rows={6}
          defaultValue={mixed ? "" : settings.projectInstructions}
          placeholder={
            mixed
              ? gt`Mixed. Enter instructions to apply to all selected targets.`
              : gt`Answer in British English. Open draft pull requests, never merge.`
          }
          onBlur={(event) => {
            const value = event.target.value.trim();
            if (edited.current && (mixed || value !== settings.projectInstructions))
              updateSettings({ projectInstructions: value });
            edited.current = false;
          }}
        />
      </div>
    </SettingsRow>
  );
}
