import Link from "next/link";
import { Icon, type IconName } from "@badabhai/icons";

export type NumbersTab = "weekly" | "out-of-credits" | "launch-test-a" | "launch-test-b";

const TABS: readonly { value: NumbersTab; label: string; href: string; icon: IconName }[] = [
  { value: "weekly", label: "Weekly numbers", href: "/numbers", icon: "chart-donut" },
  { value: "out-of-credits", label: "Out-of-credits calls", href: "/numbers/out-of-credits", icon: "phone" },
  { value: "launch-test-a", label: "Launch test A", href: "/numbers/launch-test-a", icon: "rocket-launch" },
  { value: "launch-test-b", label: "Launch test B", href: "/numbers/launch-test-b", icon: "handshake" },
];

/** The four peer surfaces of Numbers — a real navigation bar, not filter chips. */
export function NumbersTabs({ active }: { active: NumbersTab }) {
  return (
    <nav className="numbers-tabs" aria-label="Numbers views">
      {TABS.map((tab) => (
        <Link
          key={tab.value}
          className="numbers-tab"
          href={tab.href}
          aria-current={tab.value === active ? "page" : undefined}
        >
          <Icon name={tab.icon} />
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
