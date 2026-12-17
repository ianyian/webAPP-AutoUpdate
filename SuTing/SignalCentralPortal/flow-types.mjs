export const defaultFlowTypeId = 'unit-flow-type';

export function defaultFlowTypes() {
  return [{ id:defaultFlowTypeId, name:'unit flow type', description:'Unit flow checks' }];
}

export function validateFlowTypes(types, checks) {
  if (!Array.isArray(types)) return 'Flow types must be a list.';
  const ids = new Set();
  const names = new Set();
  for (const type of types) {
    if (!type || typeof type.id !== 'string' || !type.id.trim() || type.id.length > 100 ||
        typeof type.name !== 'string' || !type.name.trim() || type.name.trim().length > 200 ||
        typeof type.description !== 'string' || type.description.length > 500) {
      return 'Each flow type requires an ID, a name of up to 200 characters, and a description of up to 500 characters.';
    }
    if (ids.has(type.id) || names.has(type.name.trim().toLowerCase())) return 'Flow type names and IDs must be unique.';
    ids.add(type.id);
    names.add(type.name.trim().toLowerCase());
  }
  if (Array.isArray(checks) && checks.some(check => !ids.has(check?.flowTypeId ?? defaultFlowTypeId))) {
    return 'Each flow check must belong to an existing flow type.';
  }
  return null;
}
