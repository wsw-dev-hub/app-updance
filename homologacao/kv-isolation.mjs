// Somente em homologação: captura atual permanece; credenciais, regras e caches usam chaves isoladas.
// Prefixo físico compartilhado entre Academy e App no KV de homologação.
const RESERVED_PREFIX = 'udx:homologacao:';
const AUTH_PREFIX = RESERVED_PREFIX + 'runtime:v2:';
const IS_SESSION_KEY = /^(?:msess|asess|magic|handoff):/;
const IS_ISOLATED_KEY = /^(?:admin|access|allow|cd):/;
export function isolateHomologationKV(kv) {
  const physical = key => {
    if (typeof key !== 'string' || key.startsWith(RESERVED_PREFIX))
      throw new TypeError('Chave KV lógica inválida');
    return IS_SESSION_KEY.test(key) || IS_ISOLATED_KEY.test(key) ? AUTH_PREFIX + key : key;
  };
  return {
    get(key, ...args) { return kv.get(physical(key), ...args); },
    put(key, ...args) { return kv.put(physical(key), ...args); },
    delete(key, ...args) { return kv.delete(physical(key), ...args); },
    async list(options) {
      if (typeof options?.prefix !== 'string' || !IS_SESSION_KEY.test(options.prefix))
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
