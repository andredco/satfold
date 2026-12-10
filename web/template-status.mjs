import { useSyncExternalStore } from 'react';
import { getMainnetTemplateScope } from '../mainnet/template.mjs';

function subscribe(listener) {
  const events = ['kilnmark:template', 'storage'];
  for (const event of events) window.addEventListener(event, listener);
  return () => {
    for (const event of events) window.removeEventListener(event, listener);
  };
}

export function useTemplateScope() {
  return useSyncExternalStore(subscribe, getMainnetTemplateScope);
}
