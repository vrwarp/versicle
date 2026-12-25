import * as React from "react"
import { cn } from "@lib/utils"
import { isImeComposing } from "./ime"

export type InputProps = React.InputHTMLAttributes<HTMLInputElement>

/**
 * Input component wrapper around standard HTML input.
 * `onKeyDown` does not see the Enter/Escape that drives an IME composition.
 */
const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, onKeyDown, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(
          "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:text-base disabled:cursor-not-allowed disabled:opacity-50",
          className
        )}
        ref={ref}
        {...props}
        onKeyDown={(event) => {
          if ((event.key === "Enter" || event.key === "Escape") && isImeComposing(event.nativeEvent)) return
          onKeyDown?.(event)
        }}
      />
    )
  }
)
Input.displayName = "Input"

export { Input }
