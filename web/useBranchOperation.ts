import { useRef } from 'react';
import { api } from './api.ts';

export function useBranchOperation(branchId: string) {
  const last = useRef({ payload: '', id: '' });
  return (url: string, body: object, method = 'POST') => {
    const payload = JSON.stringify({ url, method, branchId, ...body });
    if (last.current.payload !== payload) last.current = { payload, id: crypto.randomUUID() };
    return api(url, method, { ...body, branchId, operationId: last.current.id });
  };
}
