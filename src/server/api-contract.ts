import contract from '../../contracts/foundation-api-v1.json' with { type: 'json' };
import catalogContract from '../../contracts/catalog-inventory-v1.json' with { type: 'json' };
import catalogLifecycleContract from '../../contracts/catalog-lifecycle-v1.json' with { type: 'json' };
import costReconciliationContract from '../../contracts/cost-reconciliation-v1.json' with { type: 'json' };
import posContract from '../../contracts/pos-api-v1.json' with { type: 'json' };
import { dereference } from '../contract-ref.ts';
type Json = { content: { 'application/json': { schema: object } } };
interface OperationContract {
  requestBody?: Json;
  responses: Record<string, Json>;
  parameters: { name: string; in: string; required: boolean; schema: object }[];
}
/** Every operation of the HTTP contracts, with references resolved. */
export const contractPaths = Object.assign({}, ...[contract, catalogContract, catalogLifecycleContract, costReconciliationContract, posContract]
  .map(document => dereference(document.paths, document))) as Record<string, Record<string, OperationContract>>;
export function routeSchema(path: string, method: string) {
  const op = contractPaths[path]?.[method];
  if (!op) throw new Error('route_missing_from_contract');
  function parameters(location: string) {
    const props = op!.parameters.filter(p => p.in === location);
    return { type: 'object', additionalProperties: false,
      properties: Object.fromEntries(props.map(p => [p.name, p.schema])), required: props.filter(p => p.required).map(p => p.name) };
  }
  return { ...(op.requestBody ? { body: op.requestBody.content['application/json'].schema } : {}),
    params: parameters('path'), querystring: parameters('query'),
    response: Object.fromEntries(Object.entries(op.responses).map(([code, value]) => [code, value.content['application/json'].schema])) };
}
