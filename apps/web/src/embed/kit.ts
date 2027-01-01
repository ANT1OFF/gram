import type { ReactElement } from "react";

import { AgentIcon as AppAgentIcon } from "@/agents/agent-display";
import { watchWindowLights as watchLights } from "@/desktop/window-lights";

export {
  CodeEditor,
  type CodeEditorHandle,
  type CodeEditorMarker,
} from "@/components/code/code-editor";
export { Diff } from "@/components/code/diff";
export { lineDiff, type DiffLine, type DiffSpan } from "@/components/code/text-diff";
export {
  AvatarRow,
  type AvatarRowProps,
  type AvatarRowTag,
  type AvatarRowTagLook,
  type AvatarRowTone,
} from "@/components/avatar-row";
export { DeviceAskPlace, type DeviceAskPlaceProps } from "@/desktop/device-ask-place";
export { EmptyState, type EmptyAction, type EmptyIcon } from "@/components/empty-state";
export { Hint } from "@/components/hint";
export { namedMachines, readableNames } from "@/lib/machine-names";
export { OverlayOpened } from "@/lib/overlay-opened";
export {
  Identicon,
  type IdenticonMotion,
  type IdenticonProps,
  type IdenticonState,
} from "@/components/identicon/identicon";
export { IdenticonMaker, type IdenticonMakerProps } from "@/components/identicon/identicon-maker";
export {
  drawIdenticon,
  IDENTICON_PARTS,
  parseIdenticonSpec,
  type IdenticonSpec,
} from "@/components/identicon/spec";
export {
  DataTable,
  type DataTableColumn,
  type DataTableProps,
  type DataTableSort,
} from "@/components/data-table";
export { TreeChart, type TreeChartProps } from "@/components/tree-chart";
export { TreeList, type TreeListProps, type TreeNode } from "@/components/tree-list";
export { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
export {
  Avatar,
  type AvatarGlyph,
  type AvatarMarkProps,
  type AvatarProps,
  type AvatarSize,
  type AvatarStatus,
  type AvatarStatusProps,
} from "@/components/ui/avatar";
export { Badge } from "@/components/ui/badge";
export { Button, buttonVariants } from "@/components/ui/button";
export { ButtonGroup } from "@/components/ui/button-group";
export { Checkbox, RadioGroup, type RadioOption } from "@/components/ui/checkbox";
export { ColorField, parseHex } from "@/components/ui/color-field";
export { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
export { Input, InputGroup, Textarea } from "@/components/ui/input";
export {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "@/components/ui/menu";
export { Meter, meterTone, type MeterTone } from "@/components/ui/meter";
export {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
export { Skeleton } from "@/components/ui/skeleton";
export { Switch } from "@/components/ui/switch";
export { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
export { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
export { Shimmer } from "@/motion/shimmer";
export { Field, OptionGroup, SettingRow, Toggle, type OptionGroupOption } from "@/settings/fields";
export { WorkerMachinesRow } from "@/settings/worker-machines-row";
export { SettingsGroup } from "@/settings/settings-group";
export { SideResizeHandle } from "@/shell/side-resize";
export { TitlebarPopover as Popover } from "@/shell/titlebar-popover";
export { DialogShell as Dialog, Sheet } from "@/thread/dialog-shell";

export { applyGramTheme } from "./apply-theme";
export { Page } from "./page";

/**
 * An agent's mark ("claude", "codex") in its provider's brand colour, for a page that lists model
 * accounts or agents. `labelled` where it stands alone, so it is the name to a screen reader.
 */
export const AgentIcon: (props: {
  agent: string;
  className?: string;
  labelled?: boolean;
}) => ReactElement = AppAgentIcon;

/**
 * Keeps the root's `--window-lights-inset` as wide as macOS's window buttons in a desktop app's
 * window without a title bar, given `gramHostedSite.window`. Returns the cleanup.
 */
export const watchWindowLights: (window: {
  readonly platform: string;
  readonly zoomFactor?: () => number;
  readonly fullScreen?: {
    get(): Promise<boolean>;
    onChange(callback: (fullScreen: boolean) => void): () => void;
  };
}) => () => void = watchLights;

export { cn, type ClassInput } from "./kit-cn";
