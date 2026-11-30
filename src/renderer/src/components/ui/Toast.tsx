import { AnimatePresence, motion } from "framer-motion";
import { enter, exit } from "@/lib/motion";
import { useUi } from "@/state/ui";

/** A short typewriter message above the player ("Link copied"), gone after a couple of seconds. */
export default function Toast() {
  const toast = useUi((s) => s.toast);
  const full = useUi((s) => s.fullOpen);
  const mini = useUi((s) => s.miniPlayer);
  const dismiss = useUi((s) => s.dismissToast);
  return (
    <div aria-live="polite" aria-atomic="true" className={`toast-host pointer-events-none absolute inset-x-0 z-50 flex justify-center ${mini ? "bottom-4" : full ? "top-14" : "bottom-24"}`}>
      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.id}
            onFocusCapture={() => useUi.getState().pauseToast()}
            onBlurCapture={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null) && !e.currentTarget.matches(":hover")) useUi.getState().resumeToast(); }}
            onPointerEnter={() => useUi.getState().pauseToast()}
            onPointerLeave={(e) => { if (!e.currentTarget.contains(document.activeElement)) useUi.getState().resumeToast(); }}
            initial={{ opacity: 0, y: 4, rotate: 0 }}
            animate={{ opacity: 1, y: 0, rotate: -1, transition: enter() }}
            exit={{ opacity: 0, y: 4, transition: exit() }}
            style={{ pointerEvents: toast.action ? "auto" : "none" }}
            className="toast-notice paper-fill sketch sketch-thin flex items-center gap-2 rounded-md px-4 py-2 font-type text-sm text-text shadow-[3px_5px_0_rgba(0,0,0,0.45)]"
          >
            <span aria-hidden="true" className="text-glow">✦</span>
            <span>{toast.text}</span>
            {toast.action && (
              <button
                type="button"
                onClick={() => {
                  const run = toast.action?.onClick;
                  dismiss();
                  run?.();
                }}
                className="ml-2 min-h-8 rounded border border-current bg-white/10 px-3 py-1 text-sm font-semibold text-[var(--accent)] transition-colors hover:bg-white/20 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                {toast.action.label}
              </button>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
