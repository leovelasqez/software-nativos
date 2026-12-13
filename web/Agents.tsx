import { useEffect, useState } from 'react';
import type { Action } from '../src/contracts.ts';
import { api, date } from './api.ts';
import type { Me } from './api.ts';
import { AdminTable, Dialog, Heading, Notice, Reason, SaveForm } from './components.tsx';
import { Icon } from './Icon.tsx';

type Agent = { id: string; name: string; active: boolean; branchIds: string[]; actions: Action[]; createdAt: string; rotatedAt: string };
type Change = { agent: Agent; kind: 'rotate' | 'revoke' };
const permissions = [
  ['data.read', 'Consultar datos'],
  ['inventory.manage', 'Actualizar inventario'],
  ['product.price.write', 'Cambiar precios'],
  ['product.create', 'Importar productos'],
  ['recipe.create', 'Incluir recetas en las importaciones'],
  ['purchase.read', 'Consultar compras'],
  ['purchase.write', 'Registrar compras']
] as const satisfies readonly (readonly [Action, string])[];
const permissionLabels = new Map<Action, string>(permissions);

export function Agents({ me }: { me: Me }) {
  const [items, setItems] = useState<Agent[]>([]); const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(''); const [notice, setNotice] = useState('');
  const [connection, setConnection] = useState<Agent | 'new' | null>(null);
  const [change, setChange] = useState<Change | null>(null);
  const [credential, setCredential] = useState<{ name: string; token: string } | null>(null);
  const editing = connection === 'new' ? null : connection;
  const endpoint = window.location.origin + '/api/agent/v1/mcp';
  const codex = `[mcp_servers.nativos]\nurl = ${JSON.stringify(endpoint)}\nbearer_token_env_var = "NATIVOS_AGENT_TOKEN"`;
  const claude = JSON.stringify({ mcpServers: { nativos: { type: 'http', url: endpoint, headers: { Authorization: 'Bearer ${NATIVOS_AGENT_TOKEN}' } } } }, null, 2);
  async function load() {
    try { setItems((await api<{ items: Agent[] }>('/agents')).items); setError(''); }
    catch (e) { setError((e as Error).message); } finally { setLoaded(true); }
  }
  useEffect(() => { void load(); }, []);
  async function copyToken() {
    if (!credential) return;
    try { await navigator.clipboard.writeText(credential.token); setNotice('Credencial copiada. Guárdala en la configuración privada de tu equipo.'); }
    catch { setNotice('No fue posible copiar automáticamente. Selecciona la credencial y cópiala.'); }
  }
  async function saveConnection(data: FormData) {
    const branchIds = data.getAll('branchId').map(String);
    const legacyActions = editing?.actions.filter(action => !permissionLabels.has(action)) ?? [];
    const actions = [...data.getAll('action').map(String), ...legacyActions];
    if (!branchIds.length) throw new Error('Selecciona al menos una sucursal.');
    if (!actions.length) throw new Error('Selecciona al menos un permiso.');
    const access = { branchIds, actions, reason: String(data.get('reason')) };
    if (editing) {
      await api(`/agents/${editing.id}/access`, 'PUT', access);
      setNotice(`Acceso actualizado para ${editing.name}.`);
    } else {
      const name = String(data.get('name'));
      const result = await api<{ token: string }>('/agents', 'POST', { ...access, name });
      setCredential({ name, token: result.token });
      setNotice('');
    }
    setConnection(null);
    await load();
  }
  return <>
    <Heading eyebrow="CONEXIONES" title="Agentes de IA" action={<button className="primary" onClick={() => setConnection('new')}>+ Nueva conexión</button>}>Conecta Codex o Claude Code para consultar datos y ejecutar los cambios que autorices.</Heading>
    {error && <Notice error>{error}</Notice>}{notice && <Notice>{notice}</Notice>}
    <section className="panel"><div className="panel-toolbar"><h2>Conexiones autorizadas</h2><button className="secondary" onClick={() => void load()}>Actualizar conexiones</button></div>
      <AdminTable label="Conexiones de agentes" rows={items} empty={loaded ? 'Todavía no tienes conexiones de agentes.' : 'Cargando conexiones…'} columns={[
        { heading: 'Nombre', cell: agent => agent.name },
        { heading: 'Sucursales', cell: agent => agent.branchIds.map(id => me.branches.find(branch => branch.id === id)?.name ?? id).join(', ') },
        { heading: 'Acceso', cell: agent => agent.actions.length === 1 && agent.actions[0] === 'data.read'
          ? 'Solo lectura' : agent.actions.map(action => permissionLabels.get(action) ?? action).join(', ') },
        { heading: 'Estado', cell: agent => agent.active ? 'Activa' : 'Revocada' },
        { heading: 'Última credencial', cell: agent => date(agent.rotatedAt) },
        { heading: 'Acciones', cell: agent => <div className="admin-table-actions">
          <button className="secondary" disabled={!agent.active} onClick={() => setConnection(agent)} aria-label={`Editar acceso de ${agent.name}`}>Editar acceso</button>
          <button className="secondary" disabled={!agent.active} onClick={() => setChange({ agent, kind: 'rotate' })} aria-label={`Renovar ${agent.name}`}>Renovar credencial</button>
          <button className="secondary caution-action" disabled={!agent.active} onClick={() => setChange({ agent, kind: 'revoke' })} aria-label={`Revocar ${agent.name}`}><Icon name="warning"/>Revocar acceso</button>
        </div> },
      ]}/>
    </section>
    <section className="panel agent-connection-guide"><h2>Conectar tu asistente</h2><p>Crea una conexión por asistente. Guarda su credencial en la variable de entorno <code>NATIVOS_AGENT_TOKEN</code> del equipo desde el que abrirás el asistente. La credencial sólo se muestra al crearla o renovarla.</p>
      <label>Dirección de conexión<input readOnly value={endpoint} onFocus={e => e.currentTarget.select()} /></label>
      <p>Si el asistente usa la dirección con <code>/read-only</code>, actualízala a la dirección de arriba para usar los permisos de escritura. Abre una sesión nueva para cargar las herramientas.</p>
      <details><summary>Configuración para Codex</summary><p>Añade este bloque a la configuración MCP de Codex. Define la variable privada y vuelve a abrir Codex para cargarla.</p><pre>{codex}</pre></details>
      <details><summary>Configuración para Claude Code</summary><p>Combina esta entrada con tu archivo <code>.mcp.json</code>. Define la variable privada antes de iniciar Claude Code. Comprueba el estado con <code>/mcp</code>.</p><pre>{claude}</pre></details>
      <p>Después de conectar, puedes pedirle al asistente que muestre tus sucursales y su última sincronización.</p>
    </section>
    {connection && <Dialog title={editing ? 'Editar acceso' : 'Nueva conexión'} onClose={() => setConnection(null)}
      focusSelector={editing ? 'input[name="branchId"]' : 'input[name="name"]'}>
      <SaveForm label={editing ? 'Guardar acceso' : 'Crear conexión'} onSave={saveConnection}>
        {editing ? <p><strong>{editing.name}</strong></p> :
          <label>Nombre de la conexión<input name="name" minLength={2} maxLength={100} placeholder="Por ejemplo, Codex inventario" required /></label>}
        <fieldset className="choice-group">
          <legend>Sucursales autorizadas</legend>
          {me.branches.map(branch => <label className="check" key={branch.id}>
            <input type="checkbox" name="branchId" value={branch.id} defaultChecked={editing?.branchIds.includes(branch.id)} />{branch.name}
          </label>)}
        </fieldset>
        <fieldset className="choice-group agent-permissions">
          <legend>Permisos</legend>
          {permissions.map(([action, label]) => <label className="check" key={action}>
            <input type="checkbox" name="action" value={action} defaultChecked={editing ? editing.actions.includes(action) : action === 'data.read'} />{label}
          </label>)}
          <small>El catálogo se comparte entre sucursales. Los cambios de precio requieren acceso a todas. Para migrar recetas, habilita también la importación de productos.</small>
        </fieldset>
        <Reason auto={editing ? 'Cambio de permisos del asistente' : 'Nueva conexión de asistente'} />
      </SaveForm>
    </Dialog>}
    {change && <Dialog title={change.kind === 'rotate' ? 'Renovar credencial' : 'Revocar acceso'} onClose={() => setChange(null)}><SaveForm label={change.kind === 'rotate' ? 'Confirmar renovación' : 'Confirmar revocación'} onSave={async data => {
      const { agent, kind } = change;
      const result = await api<{ token?: string }>(`/agents/${agent.id}${kind === 'rotate' ? '/rotate' : ''}`, kind === 'rotate' ? 'POST' : 'PATCH', { reason: String(data.get('reason')), ...(kind === 'revoke' ? { active: false } : {}) });
      setChange(null); if (result.token) { setCredential({ name: agent.name, token: result.token }); setNotice(''); } else setNotice(`Acceso revocado para ${agent.name}.`);
      await load();
    }}><p>{change.kind === 'rotate' ? `La credencial anterior de ${change.agent.name} dejará de funcionar. Actualiza después la configuración privada de ese asistente.` : `${change.agent.name} dejará de tener acceso a Nativos.`}</p><Reason auto={change.kind === 'rotate' ? 'Renovación de credencial' : 'Revocación de acceso'} /></SaveForm></Dialog>}
    {credential && <Dialog title="Guarda tu credencial" onClose={() => setCredential(null)}><p>Conexión: <strong>{credential.name}</strong>. Al cerrar esta ventana no podrás consultar esta credencial de nuevo; podrás renovarla.</p><label>Credencial nueva<input type="password" readOnly value={credential.token} autoComplete="off" onFocus={e => e.currentTarget.select()} /></label><div className="form-footer"><button className="secondary" onClick={() => void copyToken()}>Copiar credencial</button><button className="primary" onClick={() => setCredential(null)}>Ya la guardé</button></div></Dialog>}
  </>;
}
