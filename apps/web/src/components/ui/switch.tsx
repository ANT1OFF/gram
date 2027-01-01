import { Switch as SwitchPrimitive } from "@base-ui/react/switch";

import { cn } from "@/lib/utils";

function Switch({ className, ...props }: Omit<SwitchPrimitive.Root.Props, "nativeButton">) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      nativeButton
      render={<button type="button" />}
      className={cn(
        "peer relative inline-flex h-4.5 w-8 shrink-0 cursor-default items-center rounded-full border border-transparent transition-colors outline-none focus-visible:focus-ring data-checked:bg-primary data-disabled:opacity-50 data-unchecked:bg-input dark:data-unchecked:bg-input/80 phone:after:absolute phone:after:top-1/2 phone:after:left-1/2 phone:after:h-full phone:after:min-h-11 phone:after:w-full phone:after:min-w-11 phone:after:-translate-x-1/2 phone:after:-translate-y-1/2",
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-3.5 rounded-full bg-background shadow-raised transition-transform duration-(--dur-move-fast) data-checked:translate-x-[calc(100%+1px)] data-unchecked:translate-x-px dark:data-checked:bg-primary-foreground"
      />
    </SwitchPrimitive.Root>
  );
}

export { Switch };
