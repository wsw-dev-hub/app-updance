// Somente em homologação: preservar chaves de captura e allowlist.
// Prefixo físico compartilhado entre Academy e App no KV de homologação.
const AUTH_PREFIX = 'udx:homologacao:auth:v1:';
const IS_AUTH_KEY = /^(?:msess|asess|magic|handoff):/;
export function isolateHomologationKV(kv) {
  const physical = key => {
    if (typeof key !== 'string' || key.startsWith(AUTH_PREFIX))
      throw new TypeError('Chave KV lógica inválida');
    return IS_AUTH_KEY.test(key) ? AUTH_PREFIX + key : key;
  };
  return {
    get(key, ...args) { return kv.get(physical(key), ...args); },
    put(key, ...args) { return kv.put(physical(key), ...args); },
    delete(key, ...args) { return kv.delete(physical(key), ...args); },
    async list(options) {
      if (typeof options?.prefix !== 'string' || !IS_AUTH_KEY.test(options.prefix))
        throw new TypeError('Listagem de sessões exige prefixo explícito');
      const prefix = physical(options.prefix);
      const page = await kv.list({ ...options, prefix });
      return {
        ...page,
        keys: page.keys.filter(key => key.name.startsWith(prefix))
          .map(key => ({ ...key, name: key.name.slice(AUTH_PREFIX.length) })),
      };
    }
  };
}
