import { type PluginScreenProps, useRpc } from "@getpaseo/plugin/client";
import { Loading, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pressable, Text, View } from "react-native";
import { listRpc, moveRpc, type QueuedSession, skipRpc, wakeRpc } from "../shared/rpc";

type Colors = PluginScreenProps["theme"]["colors"];

const KEY = ["wake-queue", "list"];

function when(session: QueuedSession): string {
  if (session.status === "running") return "Resuming now";
  if (session.status === "compacting") return "Compacting before resume";
  if (session.status === "held") return "Not resumed: compaction or sending failed";
  if (session.resetAt === null) return "No reset time given: wake it yourself";
  const at = new Date(session.resetAt).toLocaleString(undefined, {
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
  return session.resetAt > Date.now() ? `Waiting for the limit to reset at ${at}` : `Next in line since ${at}`;
}

function details(session: QueuedSession): string {
  const parts = [session.provider];
  if (session.contextTokens) parts.push(`${Math.round(session.contextTokens / 1000)}k context`);
  if (session.willCompact) parts.push("compacts first");
  return parts.join(" · ");
}

function Button({ label, onPress, colors, disabled }: {
  label: string;
  onPress(): void;
  colors: Colors;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={{ paddingVertical: 8, paddingHorizontal: 12, borderRadius: 6, borderWidth: 1, borderColor: colors.foregroundMuted, opacity: disabled ? 0.4 : 1 }}
    >
      <Text style={{ color: colors.foreground, fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}

export function QueueScreen({ theme, layout }: PluginScreenProps) {
  const colors = theme.colors;
  const list = useRpc(listRpc);
  const wake = useRpc(wakeRpc);
  const skip = useRpc(skipRpc);
  const move = useRpc(moveRpc);
  const toast = useToast();
  const queryClient = useQueryClient();
  const queue = useQuery({ queryKey: KEY, queryFn: () => list({}), refetchInterval: 5000 });
  const act = useMutation({
    mutationFn: (run: () => Promise<{ message: string | null }>) => run(),
    onSuccess: ({ message }) => {
      if (message) toast.show(message);
    },
    onError: (error) => toast.error(String(error)),
    onSettled: () => queryClient.invalidateQueries({ queryKey: KEY }),
  });
  const muted = { color: colors.foregroundMuted, fontSize: 13 };
  const root = { flex: 1, backgroundColor: colors.surface0 };

  if (queue.isPending) return <View style={root}><Loading /></View>;
  const sessions = queue.data?.sessions ?? [];
  return (
    <ScrollView style={root} contentContainerStyle={{ padding: layout.compact ? 16 : 24, gap: 12 }}>
      {queue.isError ? <Text style={muted}>Could not load the queue: {String(queue.error)}</Text> : null}
      {sessions.length === 0 && !queue.isError ? (
        <Text style={muted}>
          Nothing is queued. A session appears here when it stops at a usage limit, and is resumed after the reset.
        </Text>
      ) : null}
      {sessions.map((session) => {
        const busy = act.isPending || session.status === "running" || session.status === "compacting";
        const { agentId } = session;
        return (
          <View key={agentId} style={{ gap: 6, paddingBottom: 12, borderBottomWidth: 1, borderBottomColor: colors.foregroundMuted }}>
            <Text style={{ color: colors.foreground, fontSize: 15 }} numberOfLines={2}>{session.title}</Text>
            <Text style={muted}>{when(session)}</Text>
            <Text style={muted}>{details(session)}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button label="Wake now" colors={colors} disabled={busy} onPress={() => act.mutate(() => wake({ agentId }))} />
              <Button label="Skip" colors={colors} disabled={busy} onPress={() => act.mutate(() => skip({ agentId }))} />
              {session.status === "waiting" ? (
                <>
                  <Button label="Earlier" colors={colors} disabled={busy} onPress={() => act.mutate(() => move({ agentId, step: -1 }))} />
                  <Button label="Later" colors={colors} disabled={busy} onPress={() => act.mutate(() => move({ agentId, step: 1 }))} />
                </>
              ) : null}
            </View>
          </View>
        );
      })}
    </ScrollView>
  );
}
