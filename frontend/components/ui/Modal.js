'use client';

import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';

/**
 * Reference-counted body scroll lock.
 *
 * Modals render through a portal, so stacked modals (e.g. a confirm dialog
 * opened from a form) are two independent `Modal` instances. Each one used to
 * write `document.body.style.overflow` directly: the first modal locked it, the
 * second locked it again, and whichever closed *first* set `overflow: 'unset'`
 * — leaving the page scrolling behind the modal that was still open. Counting
 * holders means the lock is only released when the last one closes.
 */
let scrollLocks = 0;

export function Modal({ isOpen, onClose, title, description, children, size = 'md', maxWidth }) {
  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    if (isOpen) {
      scrollLocks += 1;
      document.body.style.overflow = 'hidden';
      window.addEventListener('keydown', handleKeyDown);
      return () => {
        scrollLocks = Math.max(0, scrollLocks - 1);
        if (scrollLocks === 0) {
          document.body.style.overflow = 'unset';
        }
        window.removeEventListener('keydown', handleKeyDown);
      };
    }
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const sizeClasses = {
    sm: 'max-w-md',
    md: 'max-w-xl',
    lg: 'max-w-3xl',
    xl: 'max-w-5xl',
    full: 'max-w-7xl',
  };

  /**
   * Render at `document.body` rather than in place.
   *
   * A `position: fixed` element is measured against its nearest ancestor that
   * creates a containing block — a `backdrop-filter` (the header's
   * `backdrop-blur-xs`) or a `transform` does exactly that — and it inherits
   * that ancestor's stacking context, so its own `z-50` is capped by the
   * ancestor's z-index. The change-password modal lives inside the sticky
   * `z-30` header, which left it confined to a 64px strip at the top and
   * painted *behind* page content. Portaling to the body removes both traps
   * for every modal, wherever a caller mounts it.
   *
   * The modal is always closed during SSR (it only opens from user
   * interaction), so there is no document to portal into server-side and no
   * hydration mismatch from returning null there.
   */
  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-50 overflow-y-auto">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-slate-900/50 animate-[fadeIn_150ms_ease-out]"
        onClick={onClose}
      />

      <div className="flex min-h-full items-center justify-center p-4 text-center sm:p-0">
        <div
          className={`relative w-full overflow-hidden rounded-xl border border-slate-200 bg-white text-left shadow-2xl sm:my-8 animate-[slideUp_180ms_ease-out] ${
            maxWidth || sizeClasses[size] || sizeClasses.md
          }`}
        >
          {/* Header */}
          <div className="flex items-start justify-between border-b border-slate-100 px-6 py-4">
            <div>
              {title && <h3 className="text-lg font-semibold text-slate-900">{title}</h3>}
              {description && <p className="text-sm text-slate-500 mt-0.5">{description}</p>}
            </div>
            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600 transition"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Body */}
          <div className="px-6 py-5 max-h-[calc(85vh-120px)] overflow-y-auto">{children}</div>
        </div>
      </div>
    </div>,
    document.body
  );
}
