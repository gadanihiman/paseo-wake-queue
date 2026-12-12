import type { PluginClientContext, PluginSidebarItemProps } from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { QueueScreen } from "./client/screen";
import { SettingsScreen } from "./client/settings";

function QueueItem({ currentScreen, openScreen }: PluginSidebarItemProps) {
  return (
    <SidebarRow
      icon="AlarmClock"
      active={currentScreen?.screenId === "queue"}
      onPress={() => openScreen({ screenId: "queue" })}
    />
  );
}

export default function contribute(client: PluginClientContext) {
  client.addScreen({ id: "queue", title: "Wake Queue", Component: QueueScreen });
  client.addSidebarHeaderItem({ id: "queue", title: "Wake Queue", Component: QueueItem });
  client.addSettingsScreen({ id: "settings", title: "Wake Queue", icon: "AlarmClock", Component: SettingsScreen });
  client.addCommandCenterItem({
    id: "open-queue",
    title: "Open Wake Queue",
    icon: "AlarmClock",
    context: "global",
    onSelect({ openScreen }) {
      openScreen({ screenId: "queue" });
    },
  });
  return () => {};
}
