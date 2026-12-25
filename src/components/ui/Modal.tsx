import * as React from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { X } from "lucide-react"
import { cn } from "@lib/utils"
import { keepOpenWhileComposing } from "./ime"

/** Root Modal component (alias for Radix Dialog.Root). */
const Modal = DialogPrimitive.Root
const ModalPortal = DialogPrimitive.Portal

const ModalOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      "fixed inset-0 z-50 bg-black/50 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0",
      className
    )}
    {...props}
  />
))
ModalOverlay.displayName = DialogPrimitive.Overlay.displayName

/**
 * The control to go back to after closing. A dialog opened from a menu item
 * outlives that item, so the item's menu trigger stands in for it.
 */
function findFocusOrigin(): Element | null {
  let origin = document.activeElement
  let menu = origin?.closest('[role="menu"]')
  while (menu) {
    origin = document.getElementById(menu.getAttribute("aria-labelledby") ?? "")
    menu = origin?.closest('[role="menu"]')
  }
  return origin
}

/**
 * Radix returns focus only to a Dialog.Trigger. Most dialogs here are opened
 * through state and have none, which would drop focus on the page body.
 */
const RestoreFocusOnClose = () => {
  const [origin] = React.useState(findFocusOrigin)
  React.useEffect(() => () => {
    if (!(origin instanceof HTMLElement)) return
    const doc = origin.ownerDocument
    if (origin === doc.body) return
    // Deferred so that anything else moving focus on close takes precedence:
    // focus is claimed only while it still rests on an ancestor of the origin.
    setTimeout(() => {
      const active = doc.activeElement
      if (!origin.isConnected || (active && !active.contains(origin))) return
      origin.focus({ preventScroll: true })
    }, 0)
  }, [origin])
  return null
}

interface ModalContentProps
  extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  hideCloseButton?: boolean
}

const ModalContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  ModalContentProps
>(({ className, children, hideCloseButton, onEscapeKeyDown, ...props }, ref) => (
  <ModalPortal>
    <ModalOverlay />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        "fixed left-[50%] top-[50%] z-50 grid max-h-[calc(100dvh_-_2*max(0.5rem,var(--safe-area-inset-top),var(--safe-area-inset-bottom)))] w-full max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 overflow-y-auto border bg-background p-6 shadow-lg duration-200 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 sm:rounded-lg",
        className
      )}
      {...props}
      onEscapeKeyDown={keepOpenWhileComposing(onEscapeKeyDown)}
    >
      <RestoreFocusOnClose />
      {children}
      {!hideCloseButton && (
        <DialogPrimitive.Close className="absolute right-0.5 top-0.5 flex h-11 w-11 items-center justify-center rounded-md opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none">
          <X className="h-4 w-4" aria-hidden="true" />
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
      )}
    </DialogPrimitive.Content>
  </ModalPortal>
))
ModalContent.displayName = DialogPrimitive.Content.displayName

const ModalHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div
    className={cn(
      "flex flex-col space-y-1.5 text-center sm:text-left",
      className
    )}
    {...props}
  />
)
ModalHeader.displayName = "ModalHeader"

const ModalTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn(
      // Side padding keeps a wrapped title clear of the corner close button.
      "px-6 text-lg font-semibold leading-snug tracking-tight wrap-anywhere sm:pl-0",
      className
    )}
    {...props}
  />
))
ModalTitle.displayName = DialogPrimitive.Title.displayName

const ModalDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn("text-sm text-muted-foreground wrap-anywhere", className)}
    {...props}
  />
))
ModalDescription.displayName = DialogPrimitive.Description.displayName

export {
  Modal,
  ModalContent,
  ModalHeader,
  ModalTitle,
  ModalDescription,
}
