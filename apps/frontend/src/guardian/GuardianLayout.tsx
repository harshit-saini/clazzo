import { AppShell } from "../components/AppShell";
import { UsersIcon } from "../icons";

const NAV_ITEMS = [{ to: "/guardian", label: "My children", end: true, icon: <UsersIcon size={17} /> }];

export function GuardianLayout() {
  return <AppShell brand="Clazzo" navItems={NAV_ITEMS} settingsTo="/guardian/settings" />;
}
