'use client';

import { useState } from 'react';

interface Labels { addToCart: string; added: string; goToCart: string; loginForCart: string; login: string; cartError: string }

/** Adds one item through the existing cart API (same origin behind the gateway, session cookie). */
export function AddToCart({ productRef, labels, cartHref, loginHref, showServerMessage }: {
  productRef: string; labels: Labels; cartHref: string; loginHref: string; showServerMessage: boolean;
}) {
  const [state, setState] = useState<'idle' | 'busy' | 'added' | 'login' | 'error'>('idle');
  const [message, setMessage] = useState('');

  async function add() {
    setState('busy');
    setMessage('');
    try {
      const response = await fetch('/v1/cart/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productRef, quantity: 1 }),
        signal: AbortSignal.timeout(10000),
      });
      if (response.status === 401) return setState('login');
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { message?: unknown } | null;
        setMessage(showServerMessage && typeof body?.message === 'string' ? body.message : labels.cartError);
        return setState('error');
      }
      setState('added');
    } catch {
      setMessage(labels.cartError);
      setState('error');
    }
  }

  return (
    <div>
      <button type="button" onClick={add} disabled={state === 'busy'}>{labels.addToCart}</button>
      <p className="buy-status" role="status">
        {state === 'added' ? <>{labels.added} <a href={cartHref}>{labels.goToCart}</a></> : null}
        {state === 'login' ? <>{labels.loginForCart} <a href={loginHref}>{labels.login}</a></> : null}
        {state === 'error' ? message : null}
      </p>
    </div>
  );
}
