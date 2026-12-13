// Smart OPD Care Navigator launcher: the floating "Ask Smart OPD AI" button (bottom right, live
// pulse) on the landing page, the sign-in page and the patient portal. The drawer itself is
// loaded on first open. Other screens open it with openAssistant({ intent }) — e.g. the portal's
// "Need help choosing a department or branch? Ask AI" link.
import { lazy, Suspense, useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Sparkles } from 'lucide-react';
import './assistant.css';

const AssistantDrawer = lazy(() => import('./AssistantDrawer.jsx'));
const EVENT = 'smartopd:assistant';

/** Open the assistant from anywhere; `intent` runs one of the five quick actions straight away. */
export function openAssistant(detail = {}) {
  window.dispatchEvent(new CustomEvent(EVENT, { detail }));
}

/** In-page trigger: "Need help choosing a department or branch? Ask AI". */
export function AskAiLink({ className = '', children, intent = 'choose_department' }) {
  return (
    <button type="button" className={`sa-asklink ${className}`} onClick={() => openAssistant({ intent })}>
      <Sparkles size={15} aria-hidden="true" />
      <span>{children || 'Need help choosing a department or branch?'}</span>
      <strong>Ask AI</strong>
    </button>
  );
}

/**
 * @param {{ placement: 'public' | 'patient' }} props
 *   public  — landing / sign-in page (token links open the patient section in this tab)
 *   patient — inside the patient portal (in-app navigation)
 */
export default function SmartOPDAssistant({ placement = 'public' }) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState(null);
  const reduce = useReducedMotion();

  useEffect(() => {
    const onOpen = (e) => {
      setLoaded(true);
      setOpen(true);
      if (e.detail && (e.detail.intent || e.detail.text)) setPending({ ...e.detail, at: Date.now() });
    };
    window.addEventListener(EVENT, onOpen);
    return () => window.removeEventListener(EVENT, onOpen);
  }, []);

  const show = () => {
    setLoaded(true);
    setOpen(true);
  };

  return (
    <>
      <AnimatePresence>
        {!open && (
          <motion.button
            key="trigger"
            type="button"
            className="sa-trigger"
            onClick={show}
            onMouseEnter={() => setLoaded(true)}
            onFocus={() => setLoaded(true)}
            initial={reduce ? false : { opacity: 0, y: 16, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.92 }}
            whileHover={reduce ? undefined : { y: -2 }}
            whileTap={reduce ? undefined : { scale: 0.96 }}
            transition={{ type: 'spring', stiffness: 380, damping: 28 }}
            aria-haspopup="dialog"
          >
            <span className="sa-trigger-icon" aria-hidden="true">
              <Sparkles size={18} />
            </span>
            <span className="sa-trigger-text">Ask Smart OPD AI</span>
            <span className="sa-live" aria-hidden="true">
              <span className="sa-live-ring" />
              <span className="sa-live-dot" />
            </span>
          </motion.button>
        )}
      </AnimatePresence>
      {loaded && (
        <Suspense fallback={null}>
          <AssistantDrawer
            open={open}
            onClose={() => setOpen(false)}
            placement={placement}
            pending={pending}
            onPendingDone={() => setPending(null)}
          />
        </Suspense>
      )}
    </>
  );
}
