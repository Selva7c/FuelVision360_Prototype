import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import type { AppScreenId } from '../types/models';

export type ToastScope = AppScreenId | 'global';
export type ToastType = 'success' | 'error' | 'warning' | 'info';

export interface ScopedToast {
  id: string;
  scope: ToastScope;
  type: ToastType;
  text: string;
  createdAt: number;
}

interface ToastContextValue {
  toastsByScope: Partial<Record<ToastScope, ScopedToast[]>>;
  pushToast: (scope: ToastScope, type: ToastType, text: string) => void;
  dismissToast: (scope: ToastScope, id: string) => void;
  clearScope: (scope: ToastScope) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [toastsByScope, setToastsByScope] = useState<Partial<Record<ToastScope, ScopedToast[]>>>({});

  const dismissToast = useCallback((scope: ToastScope, id: string) => {
    setToastsByScope((prev) => ({
      ...prev,
      [scope]: (prev[scope] || []).filter((t) => t.id !== id),
    }));
  }, []);

  const clearScope = useCallback((scope: ToastScope) => {
    setToastsByScope((prev) => ({
      ...prev,
      [scope]: [],
    }));
  }, []);

  const pushToast = useCallback(
    (scope: ToastScope, type: ToastType, text: string) => {
      const id = `toast_${scope}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const toast: ScopedToast = {
        id,
        scope,
        type,
        text,
        createdAt: Date.now(),
      };
      setToastsByScope((prev) => ({
        ...prev,
        [scope]: [toast, ...(prev[scope] || [])].slice(0, 3),
      }));
    },
    []
  );

  const value = useMemo(
    () => ({ toastsByScope, pushToast, dismissToast, clearScope }),
    [toastsByScope, pushToast, dismissToast, clearScope]
  );

  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
};

/**
 * Screen-isolated toast hook.
 * Toasts emitted on one screen NEVER leak onto another screen.
 */
export function useScreenToast(scope: ToastScope) {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error('useScreenToast must be used within ToastProvider');
  }
  const toasts = ctx.toastsByScope[scope] || [];
  const notify = useCallback(
    (type: ToastType, text: string) => ctx.pushToast(scope, type, text),
    [ctx, scope]
  );
  const dismiss = useCallback(
    (id: string) => ctx.dismissToast(scope, id),
    [ctx, scope]
  );
  const clear = useCallback(() => ctx.clearScope(scope), [ctx, scope]);

  return { toasts, notify, dismiss, clear };
}
