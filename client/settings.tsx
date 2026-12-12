import { type PluginSurfaceProps, useSettings } from "@getpaseo/plugin/client";
import {
  Loading,
  ScrollView,
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsSection,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Text, View } from "react-native";
import { DEFAULT_PROMPT, wakeSettings } from "../shared/settings";

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(wakeSettings);
  const toast = useToast();
  const [draft, setDraft] = useState<{ gap?: string; compact?: string; prompt?: string }>({});
  // Inputs keep their own text, so a reset remounts them with the new values.
  const [generation, setGeneration] = useState(0);
  const root = { flex: 1, backgroundColor: theme.colors.surface0 };

  if (settings.status === "loading") return <View style={root}><Loading /></View>;
  if (settings.status !== "ready") {
    return (
      <View style={[root, { padding: 16 }]}>
        <Text style={{ color: theme.colors.foreground }}>These settings cannot be read.</Text>
        <SettingsAction label="Restore defaults" actionLabel="Reset" onPress={() => void settings.reset()} />
      </View>
    );
  }
  const { values, revision, saving } = settings;

  async function save(next: typeof values) {
    const parsed = wakeSettings.schema.safeParse(next);
    if (!parsed.success) return toast.error("Check the numbers and the prompt");
    if (await settings.save(parsed.data as typeof values, revision)) toast.show("Saved");
    else toast.error("Could not save");
  }

  return (
    <ScrollView style={root} contentContainerStyle={{ padding: 16, gap: 16 }}>
      <SettingsSection title="Wake Queue">
        <SettingsCard>
          <SettingsSwitch
            label="Resume sessions after a usage limit"
            value={values.enabled}
            disabled={saving}
            onValueChange={(enabled) => void save({ ...values, enabled })}
          />
          <SettingsInput
            key={`gap-${generation}`}
            label="Minutes between sessions"
            hint="One session per account is woken, then the next after at least this long."
            initialValue={String(values.gapMinutes)}
            onChangeText={(gap) => setDraft((current) => ({ ...current, gap }))}
          />
          <SettingsInput
            key={`compact-${generation}`}
            label="Compact above this many context tokens"
            hint="Claude sessions only. 0 turns compaction off."
            initialValue={String(values.compactAboveTokens)}
            onChangeText={(compact) => setDraft((current) => ({ ...current, compact }))}
          />
          <SettingsInput
            key={`prompt-${generation}`}
            label="Continue prompt"
            initialValue={values.prompt}
            onChangeText={(prompt) => setDraft((current) => ({ ...current, prompt }))}
          />
          <SettingsAction
            label="Save changes"
            actionLabel="Save"
            disabled={saving}
            onPress={() =>
              void save({
                ...values,
                gapMinutes: Number(draft.gap ?? values.gapMinutes),
                compactAboveTokens: Number(draft.compact ?? values.compactAboveTokens),
                prompt: (draft.prompt ?? values.prompt).trim() || DEFAULT_PROMPT,
              })
            }
          />
          <SettingsAction
            label="Restore defaults"
            actionLabel="Reset"
            disabled={saving}
            onPress={() =>
              void settings.reset().then(() => {
                setDraft({});
                setGeneration((value) => value + 1);
              })
            }
          />
        </SettingsCard>
      </SettingsSection>
    </ScrollView>
  );
}
