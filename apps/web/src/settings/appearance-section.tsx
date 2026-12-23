import { APP_ICONS, type AppIconId } from "@gram/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronRight, CircleDashed, CircleDot, Play, SquareTerminal } from "lucide-react";
import { useEffect, useState, type ComponentType, type ReactNode } from "react";

import { errorMessage } from "@/api/errors";
import { Button } from "@/components/ui/button";
import { useEmbedShell } from "@/embed/store";
import { useShortcutHint } from "@/keyboard/use-shortcut-hint";
import { cn } from "@/lib/utils";
import { Expand } from "@/motion/expand";
import { GlideItem, GlideList } from "@/motion/glide";
import { NumberTicker } from "@/motion/number-ticker";
import { PressScale } from "@/motion/press-scale";
import { ChoiceCheck } from "@/components/choice-check";
import { Shimmer } from "@/motion/shimmer";
import { Spinner } from "@/motion/spinner";
import { NAVIGATION_POSITIONS, useNavigationLayout, useNavigationStore } from "@/stores/navigation";

import { LONG_COPY } from "./fields";
import { FontsSection } from "./fonts-section";
import { ReadingSection } from "./reading-section";
import { SearchScope } from "./search-scope";
import { Control, PaletteSections, Segmented, ThemeRows } from "./theme-section";
import { SETTINGS_STACK, SettingsGroup } from "./settings-group";

/**
 * Settings → Appearance: the theme's choices as rows (Mode, Density, Contrast, Motion), then
 * Reading, then the palette grid beside a live preview, then the accent and background over that
 * palette, then fonts. The rows and Reading come
 * first, so the settings changed most sit above the fold rather than under the palette grid. Glass
 * is the only look; the palette editor opens from the palette grid.
 */
export function AppearanceSettings() {
  return <AppearancePage preview />;
}

/** What Settings search holds of Appearance from another page: everything but the live preview. */
export function AppearanceSearch() {
  return <AppearancePage preview={false} />;
}

function AppearancePage({ preview }: { preview: boolean }) {
  return (
    <div className={cn("@container", SETTINGS_STACK)}>
      <ThemeRows />
      <NavigationRows />
      <SettingsGroup
        label="Reading"
        description="The size and width of the conversation in threads."
        keywords={READING_KEYWORDS}
        testId="reading-settings"
      >
        <ReadingSection />
      </SettingsGroup>
      {preview && (
        <SearchScope
          label="Preview"
          className="grid content-start gap-4 @xl:grid-cols-[14rem_minmax(0,1fr)]"
        >
          <SidebarSample />
          <ToolCardSample />
        </SearchScope>
      )}
      <PaletteSections>
        <AppIconControl />
      </PaletteSections>
      <SettingsGroup
        label="Fonts"
        description="The typefaces and sizes for text and code."
        keywords={FONT_KEYWORDS}
        testId="font-settings"
      >
        <FontsSection />
      </SettingsGroup>
      <HostAppearance />
    </div>
  );
}

function HostAppearance() {
  const sections = useEmbedShell((s) => s.settings.appearance) ?? [];
  return sections.map(({ id, label, description, keywords, component: Section }) => (
    <SettingsGroup
      key={id}
      label={label}
      description={description}
      {...(keywords === undefined ? {} : { keywords })}
      testId={`host-appearance-${id}`}
    >
      <Section />
    </SettingsGroup>
  ));
}

const FONT_KEYWORDS = ["typeface", "family", "monospace"];
const READING_KEYWORDS = ["transcript", "conversation", "text size", "line width"];

function NavigationRows() {
  const { position, autoHide } = useNavigationLayout();
  const pick = useNavigationStore((s) => s.pick);
  const hint = useShortcutHint("sidebar.toggle");
  return (
    <SettingsGroup
      label="Navigation"
      description="Where the sidebar's places sit, and whether they hide when not in use."
      keywords={["sidebar", "dock", "layout"]}
      testId="navigation-settings"
    >
      <Segmented
        label="Position"
        description="The sidebar at the left, or a dock of icons at the top or bottom."
        keywords={["sidebar", "dock", "top", "bottom"]}
        value={position}
        options={NAVIGATION_POSITIONS}
        onSelect={(next) => pick({ position: next })}
      />
      <Segmented
        label="Auto-hide"
        description={`Slides it away until you point at its edge, Tab into it or press ${hint === "" ? "the sidebar key" : hint}.`}
        keywords={["hide", "sidebar", "dock"]}
        value={autoHide ? "on" : "off"}
        options={AUTO_HIDE}
        onSelect={(next) => pick({ autoHide: next === "on" })}
      />
    </SettingsGroup>
  );
}

const AUTO_HIDE = ["off", "on"] as const;

const APP_ICON_NAMES: Record<AppIconId, string> = {
  gift: "Gift rune",
  fanout: "Fan-out",
  blade: "Sword",
  glass: "Runes on glass",
};

const appIconHint = (platform: string | undefined) =>
  platform === "linux"
    ? "Shows in the taskbar while Gram runs. The app launcher keeps the Gift rune."
    : "Shows in the Dock or taskbar while Gram runs. Finder and the Start menu keep the Gift rune.";

/** The desktop app's Dock or taskbar icon; absent in a browser or a shell older than it. */
export function AppIconControl() {
  const bridge = window.gram?.appIcon;
  const queries = useQueryClient();
  const { data: current } = useQuery({
    queryKey: ["app-icon"],
    queryFn: () => bridge!.get(),
    enabled: bridge !== undefined,
  });
  const choose = useMutation({
    mutationFn: (icon: AppIconId) => bridge!.set(icon),
    onSuccess: (_result, icon) => queries.setQueryData(["app-icon"], icon),
  });
  if (bridge === undefined) return null;
  return (
    <Control
      label="App icon"
      keywords={["dock", "taskbar", "logo", "icon"]}
      hint={appIconHint(window.gram?.platform)}
    >
      <div role="group" aria-label="App icon" className="grid grid-cols-4 gap-1.5">
        {APP_ICONS.map((icon) => (
          <button
            key={icon}
            type="button"
            aria-pressed={icon === current}
            aria-label={APP_ICON_NAMES[icon]}
            title={APP_ICON_NAMES[icon]}
            disabled={choose.isPending}
            onClick={() => choose.mutate(icon)}
            className={cn(
              "relative flex flex-col items-center gap-1 rounded-md border border-border p-1.5 outline-none hover:bg-accent focus-visible:focus-ring",
              icon === current && "choice-selected hover:choice-selected",
            )}
          >
            <ChoiceCheck checked={icon === current} className="absolute top-1 right-1" />
            <img src={`/app-icons/${icon}.png`} alt="" className="size-10" draggable={false} />
            <span className="text-caption leading-tight text-muted-foreground">
              {APP_ICON_NAMES[icon]}
            </span>
          </button>
        ))}
      </div>
      {choose.isError && (
        <p role="alert" className="text-meta text-destructive">
          Couldn't change the icon: {errorMessage(choose.error)}
        </p>
      )}
    </Control>
  );
}

function PreviewCard({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div
      {...{ [LONG_COPY]: "sample thread" }}
      className={cn(
        "rounded-lg border-(length:--card-border-width) border-edge bg-card p-3 shadow-raised backdrop-blur-(--surface-blur)",
        className,
      )}
    >
      {children}
    </div>
  );
}

type SampleStatus = "needs-you" | "working" | "idle";

const GROUPS: {
  status: SampleStatus;
  label: string;
  icon: ComponentType<{ className?: string }>;
  tone: string;
}[] = [
  {
    status: "needs-you",
    label: "Needs you",
    icon: CircleDot,
    tone: "text-status-needs",
  },
  {
    status: "working",
    label: "Working",
    icon: Spinner,
    tone: "text-status-working",
  },
  {
    status: "idle",
    label: "Idle",
    icon: CircleDashed,
    tone: "text-status-idle",
  },
];

const NEXT_STATUS: Record<SampleStatus, SampleStatus> = {
  working: "needs-you",
  "needs-you": "idle",
  idle: "working",
};

const SAMPLE_ROWS: {
  id: string;
  project: string;
  name: string;
  status: SampleStatus;
}[] = [
  {
    id: "fix-flaky",
    project: "api",
    name: "fix-flaky-test",
    status: "needs-you",
  },
  { id: "ui-pass", project: "web", name: "ui-pass", status: "working" },
  { id: "rewrite", project: "docs", name: "rewrite", status: "working" },
  { id: "bump-deps", project: "api", name: "bump-deps", status: "idle" },
  { id: "changelog", project: "web", name: "changelog", status: "idle" },
];

interface SidebarSampleState {
  rows: typeof SAMPLE_ROWS;
  next: number;
}

const advanceSample = (s: SidebarSampleState): SidebarSampleState => ({
  rows: s.rows.map((row, i) => (i === s.next ? { ...row, status: NEXT_STATUS[row.status] } : row)),
  next: (s.next + 2) % s.rows.length,
});

function SidebarSample() {
  const [sample, setSample] = useState<SidebarSampleState>({
    rows: SAMPLE_ROWS,
    next: 1,
  });
  const [auto, setAuto] = useState(true);
  const step = () => setSample(advanceSample);

  useEffect(() => {
    if (!auto) return;
    const id = setInterval(() => setSample(advanceSample), 2400);
    return () => clearInterval(id);
  }, [auto]);

  return (
    <aside className="flex flex-col rounded-lg border-(length:--card-border-width) border-border bg-sidebar p-2 text-sidebar-foreground shadow-raised backdrop-blur-(--surface-blur)">
      <GlideList id="appearance-sidebar">
        {GROUPS.map((group) => {
          const rows = sample.rows.filter((row) => row.status === group.status);
          return (
            <section key={group.status} className="mb-2">
              <h3 className="flex items-center gap-1.5 px-2 py-1 text-meta font-medium text-muted-foreground">
                <group.icon className={cn("size-icon-chip", group.tone)} />
                {group.label}
                <NumberTicker className="ml-auto tabular-nums" value={rows.length} />
              </h3>
              <ul>
                {rows.map((row) => (
                  <GlideItem
                    key={row.id}
                    glideId={row.id}
                    className="flex h-(--sidebar-row-height) items-center gap-1.5 rounded-(--sidebar-row-radius) px-2 text-reading hover:bg-sidebar-row-hover"
                  >
                    <span className="text-muted-foreground">{row.project}</span>
                    <span className="text-subtle">•</span>
                    <span className="truncate">{row.name}</span>
                  </GlideItem>
                ))}
              </ul>
            </section>
          );
        })}
      </GlideList>
      <div className="mt-auto flex gap-1 border-t border-border pt-2">
        <Button size="xs" variant="ghost" onClick={step}>
          Move a row
        </Button>
        <Button size="xs" variant="ghost" aria-pressed={auto} onClick={() => setAuto((a) => !a)}>
          {auto ? "Pause" : "Auto"}
        </Button>
      </div>
    </aside>
  );
}

const TOOL_OUTPUT = ` ✓ src/retry.test.ts (4 tests) 812ms
   ✓ retries with backoff
   ✓ gives up after 3 attempts

 Test Files  1 passed (1)
      Tests  4 passed (4)`;

function ToolCardSample() {
  const [open, setOpen] = useState(true);
  const [running, setRunning] = useState(false);
  const [seconds, setSeconds] = useState(1.2);

  useEffect(() => {
    if (!running) return;
    const id = setTimeout(() => {
      setRunning(false);
      setSeconds(0.8 + Math.random());
    }, 1800);
    return () => clearTimeout(id);
  }, [running]);

  return (
    <PreviewCard className="self-start">
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-expanded={open}
          aria-controls="appearance-tool-output"
          onClick={() => setOpen((o) => !o)}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-sm text-left text-reading outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          <ChevronRight
            className={cn(
              "size-icon-chip shrink-0 text-muted-foreground transition-transform duration-(--dur-move-fast)",
              open && "rotate-90",
            )}
          />
          <SquareTerminal className="size-icon-row shrink-0 text-muted-foreground" />
          <span className="font-medium">Bash</span>
          <code className="truncate font-mono text-meta text-muted-foreground">
            pnpm test retry
          </code>
        </button>
        {running ? (
          <Shimmer className="text-meta text-muted-foreground">Running…</Shimmer>
        ) : (
          <span className="flex items-center gap-1 text-meta text-success-text">
            <Check className="size-icon-row" />
            {seconds.toFixed(1)}s
          </span>
        )}
        <PressScale>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Run again"
            disabled={running}
            onClick={() => {
              setRunning(true);
              setOpen(true);
            }}
          >
            <Play />
          </Button>
        </PressScale>
      </div>
      <Expand open={open} id="appearance-tool-output">
        <pre className="mt-2 overflow-x-auto rounded-md bg-surface-2 p-2 font-mono text-meta leading-relaxed text-muted-foreground">
          {TOOL_OUTPUT}
        </pre>
      </Expand>
    </PreviewCard>
  );
}
