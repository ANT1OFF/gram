import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { cloneElement, isValidElement, useState, type MouseEvent, type ReactNode } from "react";

import { Hint } from "@/components/hint";
import { useDelayed } from "@/lib/timers";
import { cn } from "@/lib/utils";

/**
 * How long a pending action runs before its button says so. A local action is done by then and
 * shows no flicker; one that goes over the network still gets its words in good time.
 */
export const PENDING_SHOWN_AFTER_MS = 200;

const DISABLED_FILL =
  "disabled:border-border disabled:bg-muted data-disabled:border-border data-disabled:bg-muted data-disabled:hover:bg-muted";

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-lg border border-transparent bg-clip-padding text-body font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:focus-ring motion-safe:active:not-aria-[haspopup]:scale-[0.97] disabled:pointer-events-none disabled:text-disabled disabled:shadow-none data-disabled:text-disabled aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-icon-row",
  {
    variants: {
      variant: {
        default: `bg-primary text-primary-foreground hover:bg-primary/80 ${DISABLED_FILL}`,
        outline:
          "border-border bg-background text-foreground hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground dark:border-input dark:bg-transparent dark:hover:bg-muted disabled:bg-transparent data-disabled:bg-transparent data-disabled:hover:bg-transparent",
        secondary: `bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--surface-fill),var(--fg)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground ${DISABLED_FILL}`,
        ghost:
          "hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground",
        destructive: `bg-destructive-tint text-destructive hover:bg-destructive-tint-hover ${DISABLED_FILL}`,
        link: "text-link underline-offset-4 hover:underline",
      },
      size: {
        default:
          "h-8 gap-1.5 px-2.5 phone:h-11 phone:px-4 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        xs: "h-6 gap-1 rounded-[min(var(--radius-md),10px)] px-2 text-meta in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-icon-row",
        sm: "h-7 gap-1 rounded-[min(var(--radius-md),12px)] px-2.5 text-body phone:h-11 phone:px-4 in-data-[slot=button-group]:rounded-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-icon-row",
        lg: "h-9 gap-1.5 px-2.5 phone:h-11 phone:px-4 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        icon: "size-8",
        "icon-xs":
          "size-7 rounded-[min(var(--radius-md),10px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-icon-row",
        "icon-sm":
          "size-7 rounded-[min(var(--radius-md),12px)] in-data-[slot=button-group]:rounded-lg [&_svg:not([class*='size-'])]:size-icon-bar",
        "icon-lg": "size-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonPending {
  /**
   * The action the button started is under way: the button is disabled at once, keeps its focus
   * and the label it had when the action started, and after `PENDING_SHOWN_AFTER_MS` says
   * `pendingLabel` in its place. Its width holds the wider of the two from the start, so the swap
   * never moves what is beside it.
   */
  readonly pending?: boolean | undefined;
  /** What the button says while its action is slow: "Adding…". */
  readonly pendingLabel?: string | undefined;
}

interface RenderProps {
  readonly children?: ReactNode;
  readonly "aria-busy"?: boolean;
  readonly onClick?: (event: MouseEvent<HTMLElement>) => void;
}

const stopWhilePending = (event: MouseEvent<HTMLElement>) => event.preventDefault();

const LABEL = "col-start-1 row-start-1 inline-flex items-center justify-center gap-[inherit]";

function useLabelBeforePending(label: ReactNode, pending: boolean, held: boolean): ReactNode {
  const [idle, setIdle] = useState({ label });
  if (held && !pending && idle.label !== label) setIdle({ label });
  return held && pending ? idle.label : label;
}

const labelOf = (render: ButtonPrimitive.Props["render"], children: ReactNode): ReactNode =>
  isValidElement<{ children?: ReactNode }>(render) && render.props.children !== undefined
    ? render.props.children
    : children;

const FINGER_AROUND =
  "relative phone:after:absolute phone:after:top-1/2 phone:after:left-1/2 phone:after:h-full phone:after:min-h-11 phone:after:w-full phone:after:min-w-11 phone:after:-translate-x-1/2 phone:after:-translate-y-1/2";

const forFingers = (
  className: unknown,
  { variant, size }: Pick<VariantProps<typeof buttonVariants>, "variant" | "size">,
): string | undefined => {
  const growsWithItsWords = typeof className === "string" && /(^|\s)h-auto(\s|$)/.test(className);
  if (variant === "link" && growsWithItsWords) return `phone:h-auto phone:px-0 ${FINGER_AROUND}`;
  if (size === "xs" || size === "icon-xs" || size === "icon-sm") return FINGER_AROUND;
  return growsWithItsWords ? "phone:h-auto phone:min-h-11" : undefined;
};

function Button({
  className,
  variant = "default",
  size = "default",
  title,
  pending,
  pendingLabel,
  disabled,
  focusableWhenDisabled,
  children,
  render,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants> & ButtonPending) {
  const tip = size?.startsWith("icon") === true && typeof title === "string" && title !== "";
  const busy = pending === true;
  const slow = useDelayed(busy, PENDING_SHOWN_AFTER_MS);
  const idleLabel = useLabelBeforePending(
    labelOf(render, children),
    busy,
    pendingLabel !== undefined,
  );
  const label =
    pendingLabel === undefined ? (
      children
    ) : (
      <span
        data-slot="button-labels"
        data-pending-label={pendingLabel}
        className="inline-grid gap-[inherit] after:invisible after:col-start-1 after:row-start-1 after:content-[attr(data-pending-label)]"
      >
        <span className={cn(LABEL, slow && "invisible")} aria-hidden={slow || undefined}>
          {idleLabel}
        </span>
        {slow && <span className={LABEL}>{pendingLabel}</span>}
      </span>
    );
  const ownsLabel =
    pendingLabel !== undefined &&
    isValidElement(render) &&
    labelOf(render, undefined) !== undefined;
  const labelled = !isValidElement<RenderProps>(render)
    ? render
    : busy || ownsLabel
      ? cloneElement(
          render,
          busy ? { "aria-busy": true, onClick: stopWhilePending } : undefined,
          ...(ownsLabel ? [label] : []),
        )
      : render;
  const button = (
    <ButtonPrimitive
      data-slot="button"
      data-pending={busy ? (slow ? "shown" : "") : undefined}
      className={cn(
        buttonVariants({ variant, size }),
        forFingers(className, { variant, size }),
        className,
      )}
      title={tip ? undefined : title}
      {...props}
      {...(labelled === undefined ? {} : { render: labelled })}
      aria-busy={busy || props["aria-busy"]}
      disabled={disabled === true || busy}
      focusableWhenDisabled={busy || focusableWhenDisabled === true}
    >
      {label}
    </ButtonPrimitive>
  );
  return tip ? <Hint label={title} render={button} /> : button;
}

export { Button, buttonVariants };
