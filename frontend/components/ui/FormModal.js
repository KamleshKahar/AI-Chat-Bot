'use client';

import React, { useRef } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';

export function FormModal({
  isOpen,
  onClose,
  onSubmit,
  title,
  description,
  submitLabel = 'Save Changes',
  children,
  size = 'lg',
  isSubmitting = false,
}) {
  /**
   * Guard against a double submit.
   *
   * The submit button shows a spinner via `loading`, but a `<button type="submit">`
   * inside a form still fires on Enter — and a fast second click lands before
   * React re-renders the button as disabled. Holding the guard in a ref means
   * the second event sees `true` synchronously, so only one request goes out.
   */
  const inFlight = useRef(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (inFlight.current || isSubmitting) return;
    inFlight.current = true;
    try {
      if (onSubmit) {
        await onSubmit();
      }
    } finally {
      inFlight.current = false;
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={title} description={description} size={size}>
      <form onSubmit={handleSubmit} className="space-y-5">
        {children}

        <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-3 border-t border-slate-100 pt-4">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" loading={isSubmitting}>
            {submitLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}