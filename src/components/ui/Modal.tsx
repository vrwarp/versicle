import * as React from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { X } from "lucide-react"
import { cn } from "@lib/utils"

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
 * What each mounted dialog should hand focus back to, most specific first.
 *
 * Radix returns focus to the dialog's Trigger, but every dialog here is opened
 * by state and has none, so closing one dropped focus on <body> and sent
 * keyboard and screen-reader users back to the top of the page. A dialog opened
 * FROM another one (preview -> "Replace Book?") inherits the first one's list:
 * the button that opened it is gone by the time it closes.
 */
const focusReturns = new WeakMap<Element, HTMLElement[]>();

function rememberFocus(content: HTMLElement): void {
  const active = document.activeElement;
  const opener = active instanceof HTMLElement && active !== document.body ? active : null;
  if (opener && content.contains(opener)) return;
  // The dialog this one was opened from: around the opener, or on its way out
  // (its button may already have lost focus by being disabled).
  const parentDialog =
    opener?.closest('[role="dialog"]') ?? document.querySelector('[role="dialog"][data-state="closed"]');
  // A menu item is gone by then as well; its menu names the button that opened it.
  const menuButton = document.getElementById(
    opener?.closest('[role="menu"]')?.getAttribute('aria-labelledby') ?? '',
  );
  focusReturns.set(content, [
    ...(opener ? [opener] : []),
    ...(menuButton ? [menuButton] : []),
    ...((parentDialog && focusReturns.get(parentDialog)) || []),
  ]);
}

/** Give focus back, unless something (usually the next dialog) has already taken it. */
function restoreFocus(content: HTMLElement): boolean {
  if (document.activeElement && document.activeElement !== document.body) return false;
  const returnTo = focusReturns.get(content)?.find((el) => el.isConnected);
  returnTo?.focus();
  return returnTo !== undefined;
}

interface ModalContentProps
  extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  hideCloseButton?: boolean
}

const ModalContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  ModalContentProps
>(({ className, children, hideCloseButton, onOpenAutoFocus, onCloseAutoFocus, onEscapeKeyDown, ...props }, ref) => (
  <ModalPortal>
    <ModalOverlay />
    <DialogPrimitive.Content
      ref={ref}
      onEscapeKeyDown={(event) => {
        // A field that handles Escape itself (cancel an inline edit) marks
        // itself `data-escape-local`; the dialog stays open for that press.
        if (event.target instanceof Element && event.target.hasAttribute('data-escape-local')) {
          event.preventDefault();
        }
        onEscapeKeyDown?.(event);
      }}
      onOpenAutoFocus={(event) => {
        if (event.target instanceof HTMLElement) rememberFocus(event.target);
        onOpenAutoFocus?.(event);
      }}
      onCloseAutoFocus={(event) => {
        onCloseAutoFocus?.(event);
        if (event.defaultPrevented || !(event.target instanceof HTMLElement)) return;
        if (restoreFocus(event.target)) event.preventDefault();
      }}
      className={cn(
        "fixed left-[50%] top-[50%] z-50 grid w-full max-w-lg translate-x-[-50%] translate-y-[-50%] gap-4 border bg-background p-6 shadow-lg duration-200 max-h-[calc(100dvh-var(--safe-area-inset-top)-var(--safe-area-inset-bottom)-1rem)] overflow-y-auto data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 sm:rounded-lg",
        className
      )}
      {...props}
    >
      {children}
      {!hideCloseButton && (
        <DialogPrimitive.Close className="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground">
          <X className="h-4 w-4" />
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
      "text-lg font-semibold leading-none tracking-tight",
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
    className={cn("text-sm text-muted-foreground", className)}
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
