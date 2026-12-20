import { exerciseCajaUi } from './caja-ui-flow.ts';
import { expect } from '@playwright/test';
import type { BrowserData } from '../../web/offline/engine.ts';
import type { Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { AxeBuilder } from '@axe-core/playwright';
import fc from 'fast-check';
import { propertyOptions } from '../property-options.ts';
// Inspect only commercial state from the real encrypted IndexedDB aggregate.
async function commercialState(page:Page){return page.evaluate(async()=>{
 const db=await new Promise<IDBDatabase>((resolve,reject)=>{const r=indexedDB.open('nativos-caja',1);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
 try{
  const read=(name:string)=>new Promise<any>((resolve,reject)=>{const r=db.transaction('state','readonly').objectStore('state').get(name);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
  const [key,record]=await Promise.all([read('key'),read('root')]);
  const data=JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(record.iv)},key,record.cipher))) as BrowserData;
  return {sequence:data.sequence,shifts:data.shifts,outbox:data.outbox.map(o=>({id:o.operation.operationId,state:o.state})),events:data.events.length,commands:Object.keys(data.commands).sort(),receiptIds:Object.keys(data.shiftReceipts??{}).sort(),hasStoredPreview:'currentShiftPreview' in data};
 }finally{db.close();}
});}
export async function exercisePos(page: Page) {
  const nav = async (name:string) => { if(!await page.getByRole('navigation').isVisible()) await page.getByRole('button',{name:'Menú de Caja',exact:true}).click(); await page.getByRole('navigation').getByRole('button',{name,exact:true}).click(); };
  const root = 'test-results/unified-web/regression'; await mkdir(root, { recursive: true });
  await page.setViewportSize({ width: 1440, height: 1000 }); await page.goto('http://127.0.0.1:4320/caja');
  
  await expect(page.getByLabel('Sucursal', { exact: true })).toHaveValue('centro-caja');
  await expect(page.getByRole('heading', { name: 'Nueva venta' })).toBeVisible(); await page.getByRole('button', { name: 'Abrir turno', exact: true }).click();
  const dialog = page.getByRole('dialog'); await expect(dialog.getByLabel('Base de efectivo (COP)')).toBeFocused(); await dialog.getByLabel('Base de efectivo (COP)').fill('50000'); await dialog.getByRole('button', { name: 'Confirmar apertura' }).click(); await expect(dialog).not.toBeVisible();
  await nav('Turno');
  // AC-006-14: text and actions share the shift card's inset at different widths.
  await fc.assert(fc.asyncProperty(fc.integer({ min: 320, max: 1600 }), async width => {
    await page.setViewportSize({ width, height: 844 });
    const card = page.locator('.pos-shift');
    await expect(card.getByRole('button', { name: 'Registrar ingreso o salida', exact: true })).toBeVisible();
    const left = await card.evaluate(element => {
      const text = (selector: string) => {
        const range = document.createRange();
        range.selectNodeContents(element.querySelector(selector)!);
        return range.getClientRects()[0]!.left;
      };
      return [text(':scope > h2'), text(':scope > p'), element.querySelector('button')!.getBoundingClientRect().left];
    });
    expect(Math.max(...left) - Math.min(...left)).toBeLessThanOrEqual(1);
  }), { ...propertyOptions(4), examples: [[320], [1440]] });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'Registrar ingreso o salida', exact: true }).click(); await dialog.getByLabel('Clase').selectOption('expense'); await dialog.getByLabel('Importe (COP)').fill('1000'); await dialog.getByLabel('Categoría del gasto').selectOption({ label: 'Aseo (insumos y materiales)' }); await dialog.getByLabel('Motivo').fill('Gasto sintético E2E'); await dialog.getByRole('button', { name: 'Registrar movimiento' }).click(); await expect(dialog).not.toBeVisible(); await expect(page.locator('.pos-shift')).toContainText('Gasto sintético E2E'); await expect(page.locator('.pos-shift')).toContainText('49.000'); await nav('Venta');
  await page.getByRole('button').filter({ hasText: 'Batido de prueba' }).click(); await dialog.getByLabel('Cantidad', { exact: true }).fill('2'); await dialog.getByLabel(/Leche adicional/).check(); await dialog.getByRole('button', { name: 'Guardar en pedido' }).click(); await expect(dialog).not.toBeVisible();
  await page.reload(); await expect(page.getByRole('region', { name: 'Pedido' })).toContainText('2 × Batido de prueba');
  await exerciseCajaUi(page);
  for (const viewport of [{ width: 1440, height: 1000, name: 'desktop' }, { width: 390, height: 844, name: 'mobile' }]) {
    await page.setViewportSize(viewport);
    for (const dark of [false, true]) {
      const toggle = page.getByRole('switch', { name: 'Modo oscuro' }); if ((await toggle.getAttribute('aria-checked') === 'true') !== dark) await toggle.click();
      const report = await new AxeBuilder({ page }).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze(); expect(report.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) }))).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
      await page.screenshot({ path: `${root}/${viewport.name}-${dark ? 'dark' : 'light'}-sale.png`, fullPage: true });
    }
  }
  await page.getByRole('button', { name: /^Cobrar/ }).click();
  await expect(dialog.getByLabel('Vendedor', { exact: true })).toBeFocused(); await expect(dialog.getByRole('button', { name: 'Confirmar cobro' })).toBeDisabled(); await page.getByRole('dialog').getByRole('button',{name:'Efectivo',exact:true}).click(); await dialog.getByLabel('Importe 1 (COP)').fill('10000'); await dialog.getByRole('button', { name: 'Confirmar cobro' }).click(); await expect(dialog.getByRole('alert')).toContainText('insuficiente');
  await dialog.getByLabel('Importe 1 (COP)').fill('30000'); await dialog.getByRole('button', { name: 'Confirmar cobro' }).click(); await expect(dialog.getByRole('heading', { name: 'Comprobante interno' })).toBeVisible(); await expect(dialog).toContainText('28.000'); await expect(dialog).toContainText('2.000'); await expect(dialog).not.toContainText('Sin impuesto asignado'); await expect(dialog).not.toContainText('Descuento:');
  const report = await new AxeBuilder({ page }).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze(); expect(report.violations.map(v => v.id)).toEqual([]);
  await page.screenshot({ path: `${root}/mobile-receipt.png`, fullPage: true });
  // AC-017-06: Edge must paginate the short receipt alone, even with a full catalog behind it.
  await fc.assert(fc.asyncProperty(fc.integer({ min: 320, max: 1440 }), fc.boolean(), async (width, dark) => {
    await page.setViewportSize({ width, height: 844 });
    await page.evaluate(theme => document.documentElement.dataset.theme = theme, dark ? 'dark' : 'light');
    await page.emulateMedia({ media: 'print' });
    try {
      await expect(dialog.getByRole('heading', { name: /Total:/ })).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Imprimir comprobante' })).toBeHidden();
      await expect(page.getByRole('navigation')).toBeHidden();
      const pdf = await page.pdf({ width: '80mm', height: '210mm' });
      expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
    } finally { await page.emulateMedia({ media: 'screen' }); }
  }), { ...propertyOptions(3), examples: [[390, true], [1440, false]] });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Sincronizar', exact: true }).click(); await expect(page.locator('.pos-sync')).toContainText('0 pendientes');
  await nav('Comprobantes'); await expect(page.getByRole('button', { name: 'Ver copia' })).toHaveCount(1); await page.getByRole('button', { name: 'Ver copia' }).click(); await expect(dialog).toContainText('28.000'); await page.keyboard.press('Escape');
  // AC-019-03: a corrected movement no longer offers another correction.
  // The withdrawal and its counterpart preserve the original expected cash.
  await nav('Turno');
  await page.getByRole('button', { name: 'Registrar ingreso o salida', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Clase', exact: true }).selectOption('withdrawal');
  await dialog.getByRole('combobox', { name: 'Medio', exact: true }).selectOption('cash');
  await dialog.getByLabel('Importe (COP)', { exact: true }).fill('10');
  await dialog.getByLabel('Motivo', { exact: true }).fill('Retiro de revisión de código');
  await dialog.getByRole('button', { name: 'Registrar movimiento', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const correctedRow = page.locator('.movement-panel .catalog-row').filter({ hasText: 'Retiro de revisión de código' });
  await correctedRow.getByRole('button', { name: 'Corregir', exact: true }).click();
  await dialog.getByLabel('Motivo', { exact: true }).fill('Contrapartida de revisión de código');
  await dialog.getByRole('button', { name: 'Registrar contrapartida', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(correctedRow.getByRole('button', { name: 'Corregir', exact: true })).toHaveCount(0);
  await expect(page.locator('.pos-shift')).toContainText('77.000');
  // AC-006-08: close offline, keep the persisted receipt and reprint after reload.
  await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));await page.context().setOffline(true);
  await nav('Turno'); await expect(page.locator('.pos-shift')).toContainText('77.000');
  // AC-006-10/11: live review and printing must leave the financial aggregate intact.
  const beforeReview=await commercialState(page);
  await page.getByRole('button',{name:'Revisar movimientos',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Comprobante del turno en curso',exact:true})).toBeVisible();
  await expect(page.locator('.shift-receipt')).toContainText('Vista previa · El turno sigue abierto.');
  await expect(page.locator('.shift-receipt')).toContainText('Efectivo contado: Pendiente de conteo');
  await expect(page.locator('.shift-receipt')).toContainText('Diferencia: Pendiente de cierre');
  await expect(page.locator('.shift-receipt')).toContainText('Ventas (1): $ 28.000');
  await expect(page.locator('.shift-receipt section').nth(2).locator('.receipt-line')).toHaveCount(6);
  const reviewedSummary=await page.locator('.shift-receipt section').nth(1).textContent();
  await expect(page.locator('.shift-compact-summary>div').filter({hasText:'Total de ventas'}).locator('dd')).toHaveText('$ 28.000');
  await expect(page.locator('.shift-compact-summary>div').filter({hasText:'Total de movimientos'}).locator('dd')).toHaveText('$ 77.000');
  await expect(page.locator('.shift-cash-summary')).toContainText('Dinero en efectivo esperado');
  await expect(page.getByText('Observaciones:',{exact:true})).toBeVisible();
  await expect(page.locator('.shift-full-detail')).not.toHaveAttribute('open','');
  await page.getByText('Ver detalle completo',{exact:true}).click();await expect(page.getByRole('heading',{name:'Detalle de movimientos',exact:true})).toBeVisible();
  await page.getByText('Ver detalle completo',{exact:true}).click();
  for(const viewport of [{width:1440,height:1000,name:'desktop'},{width:390,height:844,name:'mobile'}]){
    await page.setViewportSize(viewport);
    for(const dark of [false,true]){
      await page.evaluate(value=>document.documentElement.dataset.theme=value,dark?'dark':'light');
      expect((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()).violations.map(v=>v.id)).toEqual([]);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
      await page.screenshot({path:root+'/review-'+viewport.name+'-'+(dark?'dark':'light')+'.png',fullPage:true});
    }
  }
  await page.evaluate(()=>{window.print=()=>{document.documentElement.dataset.reviewPrintCalls='1';};});
  await page.getByRole('button',{name:'Imprimir revisión',exact:true}).click();await expect(page.locator('html')).toHaveAttribute('data-review-print-calls','1');
  await page.getByText('Ver detalle completo',{exact:true}).click();
  await page.emulateMedia({media:'print'});await expect(page.locator('.shift-receipt')).toContainText('Vista previa · El turno sigue abierto.');
  expect(await page.locator('.thermal-receipt').evaluate(e=>parseFloat(getComputedStyle(e).width))).toBeCloseTo(72/25.4*96,0);
  await expect(page.getByRole('button',{name:'Imprimir revisión',exact:true})).not.toBeVisible();
  await expect(page.locator('.shift-full-detail')).not.toBeVisible();
  expect(await page.locator('.thermal-receipt').evaluate(e=>e.scrollHeight)).toBeLessThan(900);
  await page.screenshot({path:root+'/simple-review-print.png',fullPage:true});
  await page.emulateMedia({media:'screen'});await page.getByText('Ver detalle completo',{exact:true}).click();
  expect(await commercialState(page)).toEqual(beforeReview);await page.keyboard.press('Escape');
  await page.reload();await nav('Turno');await expect(page.getByRole('button',{name:'Cerrar turno',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'Revisar movimientos',exact:true}).click();
  await expect(page.locator('.shift-receipt')).toContainText('Ventas (1): $ 28.000');expect(await commercialState(page)).toEqual(beforeReview);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Cerrar turno' }).click(); await dialog.getByLabel('Efectivo contado (COP)').fill('77500'); await dialog.getByRole('button', { name: 'Confirmar cierre' }).click(); await expect(page.getByRole('heading', { name: 'Comprobante de cierre', exact:true })).toBeVisible();
  await expect(page.locator('.shift-receipt')).toContainText('Pendiente de sincronización');
  await expect(page.locator('.shift-receipt section').nth(1)).toHaveText(reviewedSummary!);
  await expect(page.locator('.shift-receipt')).toContainText('Ventas (1): $ 28.000');
  await expect(page.locator('.shift-receipt')).toContainText('Cambio entregado: $ 2.000');
  await expect(page.locator('.shift-compact-summary>div').filter({hasText:'Total de movimientos'}).locator('dd')).toHaveText('$ 77.000');
  await expect(page.locator('.shift-cash-summary>div').filter({hasText:'Dinero en efectivo del cierre'}).locator('dd')).toHaveText('$ 77.500');
  const receiptId=await page.locator('.shift-receipt>.receipt-number').textContent();
  const pendingBefore=(await page.locator('.pos-sync').innerText()).match(/\d+ pendientes?/)![0];
  for(const viewport of [{width:1440,height:1000,name:'desktop'},{width:390,height:844,name:'mobile'}]){
    await page.setViewportSize(viewport);
    for(const dark of [false,true]){
      await page.evaluate(value=>document.documentElement.dataset.theme=value,dark?'dark':'light');
      const report=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();expect(report.violations.map(v=>v.id)).toEqual([]);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
      await page.screenshot({path:root+'/close-'+viewport.name+'-'+(dark?'dark':'light')+'.png',fullPage:true});
    }
  }
  await page.evaluate(()=>{window.print=()=>{document.documentElement.dataset.printCalls=String(Number(document.documentElement.dataset.printCalls??'0')+1);};});
  await page.getByRole('button',{name:'Imprimir cierre',exact:true}).click();
  await expect(page.locator('html')).toHaveAttribute('data-print-calls','1');
  await page.getByText('Ver detalle completo',{exact:true}).click();
  await page.emulateMedia({media:'print'});
  expect(await page.locator('.thermal-receipt').evaluate(e=>parseFloat(getComputedStyle(e).width))).toBeCloseTo(72/25.4*96,0);
  await expect(page.getByRole('button',{name:'Imprimir cierre',exact:true})).not.toBeVisible();
  await expect(page.locator('.shift-full-detail')).not.toBeVisible();
  await expect(page.getByRole('heading',{name:'Detalle de movimientos',exact:true})).not.toBeVisible();
  expect(await page.locator('.thermal-receipt').evaluate(e=>e.scrollHeight)).toBeLessThan(900);
  await page.screenshot({path:root+'/simple-close-print.png',fullPage:true});
  await page.emulateMedia({media:'screen'});
  await page.keyboard.press('Escape'); await expect(dialog).not.toBeVisible(); await expect(page.locator('.pos-shift')).toContainText('No hay un turno abierto');
  await page.reload();await nav('Turno');await page.getByRole('button',{name:'Ver comprobante de cierre',exact:true}).click();
  await expect(page.locator('.shift-receipt>.receipt-number')).toHaveText(receiptId!);
  await expect(page.locator('.shift-receipt')).toContainText('Diferencia: $ 500');
  await expect(page.locator('.pos-sync')).toContainText(pendingBefore);
  await page.keyboard.press('Escape');await page.context().setOffline(false);
  await page.getByRole('button', { name: 'Sincronizar', exact: true }).click(); await expect(page.locator('.pos-sync')).toContainText('0 pendientes');
  const other=await page.context().newPage();await other.goto('http://127.0.0.1:4320/caja');await expect(other.getByRole('heading',{name:'Nueva venta'})).toBeVisible();await other.getByRole('navigation').getByRole('button',{name:'Comprobantes',exact:true}).click();await expect(other.getByRole('button',{name:'Ver copia'})).toHaveCount(1);await other.close();

  await page.setViewportSize({width:1440,height:1000});
  await nav('Venta');
  await page.getByRole('button',{name:'Abrir turno',exact:true}).click();await dialog.getByLabel('Base de efectivo (COP)').fill('50000');await dialog.getByRole('button',{name:'Confirmar apertura'}).click();await expect(dialog).not.toBeVisible();
  const virtualOrder=page.getByRole('tab',{selected:true});const virtualOrderId=await virtualOrder.getAttribute('data-order-id');
  const virtualLabel=await virtualOrder.getAttribute('aria-label');
  await virtualOrder.locator('..').getByRole('button',{name:/Cerrar/}).click();await expect(dialog).not.toBeVisible();
  await expect(page.locator(`[role="tab"][data-order-id="${virtualOrderId}"]`)).toHaveCount(0);
  await expect(page.getByRole('tab')).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'No hay ventas abiertas'})).toBeVisible();
  await page.context().setOffline(true);await page.reload();
  await expect(page.getByRole('tab')).toHaveCount(0);
  await page.getByRole('button',{name:'+ Nuevo pedido',exact:true}).click();
  await expect(page.getByRole('tab')).toHaveCount(1);
  await expect(page.getByRole('tab',{selected:true})).toHaveAttribute('aria-label',virtualLabel!);
  await page.getByRole('tab',{selected:true}).locator('..').getByRole('button',{name:/Cerrar/}).click();
  await expect(page.getByRole('tab')).toHaveCount(0);await page.reload();
  await expect(page.getByRole('heading',{name:'No hay ventas abiertas'})).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(0);
  for(const width of [390,1440]){
    await page.setViewportSize({width,height:900});
    await expect(page.getByRole('button',{name:'+ Nuevo pedido',exact:true})).toBeInViewport();
    expect((await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze()).violations.map(v=>v.id)).toEqual([]);
    await page.screenshot({path:`${root}/no-open-sales-${width}.png`});
  }
  await page.context().setOffline(false);
  await page.getByRole('button',{name:'Sincronizar',exact:true}).click();
  await expect(page.locator('.pos-sync')).toContainText('0 pendientes');
  await expect(page.getByRole('tab')).toHaveCount(0);
  await page.getByRole('button',{name:'+ Nuevo pedido',exact:true}).click();
  await expect(page.getByRole('tab')).toHaveCount(1);
  const freshOrder = page.getByRole('tab', { selected: true });
  const freshId = await freshOrder.getAttribute('data-order-id');
  await fc.assert(fc.asyncProperty(fc.constantFrom('Mostrador', 'Revisión', 'Entrega café'), fc.nat(200), async (label, number) => {
    const name = `${label} ${number}`;
    await freshOrder.locator('..').getByRole('button', { name: /Cambiar nombre/ }).click();
    await dialog.getByLabel('Nombre de la pestaña').fill(name);
    await dialog.getByRole('button', { name: 'Guardar nombre', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await page.reload();
    await expect(page.getByRole('tab', { name, selected: true, exact: true })).toHaveAttribute('data-order-id', freshId!);
    await expect(page.getByRole('tab')).toHaveCount(1);
  }), propertyOptions(4));
  await page.getByRole('button',{name:'+ Nuevo cliente',exact:true}).click();await dialog.getByLabel('Nombre del cliente').fill('Cliente E2E');await dialog.getByLabel('Documento',{exact:true}).fill('E2E-CLIENT');await dialog.getByLabel('Celular').fill('3000000000');await dialog.getByRole('button',{name:'Guardar y seleccionar cliente'}).click();await expect(dialog).not.toBeVisible();
  await page.getByRole('button',{name:'Datos del pedido'}).click();await dialog.getByLabel('Atención').selectOption('delivery');await dialog.getByLabel('Dirección del domicilio').fill('Dirección sintética');await dialog.getByLabel('Envío pendiente (COP)').fill('3000');await dialog.getByLabel('Nombre del pedido').fill('Domicilio E2E');await dialog.getByRole('button',{name:'Guardar pedido',exact:true}).click();await expect(dialog).not.toBeVisible();
  await page.getByRole('button').filter({hasText:'Batido de prueba'}).click();await dialog.getByLabel('Cantidad',{exact:true}).fill('3');await dialog.getByLabel(/Leche adicional/).check();await dialog.getByLabel('Tipo de descuento').selectOption('percent');await dialog.getByLabel('Descuento',{exact:true}).fill('10');await dialog.getByLabel('Notas de preparación').fill('Sin hielo · prueba');await dialog.getByRole('button',{name:'Guardar en pedido'}).click();await expect(dialog).not.toBeVisible();
    // Comanda impresa (20-12): al enviar se registra y se imprime solo lo nuevo, en la impresora de la Caja.
  await page.evaluate(()=>{(window as unknown as {printCalls:number}).printCalls=0;window.print=()=>{(window as unknown as {printCalls:number}).printCalls++;};});
  await page.getByRole('button',{name:'Enviar a preparación'}).click();const comanda=page.getByRole('dialog');await expect(comanda.getByRole('heading',{name:'COMANDA',exact:true})).toBeVisible();await expect(comanda).toContainText('3 × Batido');await expect(comanda).toContainText('Nota: Sin hielo');await expect(comanda).toContainText('Domicilio E2E');
  await expect.poll(()=>page.evaluate(()=>(window as unknown as {printCalls:number}).printCalls)).toBe(1);
  await page.emulateMedia({media:'print'});await page.screenshot({path:`${root}/comanda-impresion.png`,fullPage:true});await page.emulateMedia({media:'screen'});await page.screenshot({path:`${root}/comanda-escritorio.png`});
  await page.keyboard.press('Escape');await expect(comanda).not.toBeVisible();await expect(page.getByRole('region',{name:'Pedido'})).toContainText('Enviadas: 3');await expect(page.getByRole('button',{name:'Enviar a preparación'})).toBeDisabled();
  await page.getByRole('button',{name:'+ Nuevo pedido',exact:true}).click();await expect(page.getByRole('region',{name:'Pedido'})).toContainText('Agrega un producto');await page.getByRole('button',{name:'Datos del pedido'}).click();await dialog.getByLabel('Atención').selectOption('table');await dialog.getByLabel('Mesa',{exact:true}).fill('Mesa 2');await dialog.getByRole('button',{name:'Guardar pedido',exact:true}).click();await expect(dialog).not.toBeVisible();
  await page.getByRole('tab',{name:'Domicilio E2E',exact:true}).click();await expect(page.getByRole('region',{name:'Pedido'})).toContainText('3 × Batido');
  await page.getByRole('button',{name:'Quitar Batido de prueba',exact:true}).click();await dialog.getByLabel('Unidades a cancelar').fill('1');await dialog.getByLabel('De estas, ya preparadas').fill('1');await expect(dialog.getByLabel('Motivo',{exact:true})).toHaveCount(0);await dialog.getByRole('button',{name:'Quitar unidades',exact:true}).click();await expect(dialog).not.toBeVisible();await expect(page.getByRole('region',{name:'Pedido'})).toContainText('2 × Batido');
  await page.getByRole('button',{name:/^Cobrar/}).click();await page.getByRole('dialog').getByRole('button',{name:'Efectivo',exact:true}).click();await dialog.locator('summary').filter({hasText:'Más opciones'}).click();await dialog.getByRole('button',{name:'Dividir cuenta',exact:true}).click();await dialog.getByLabel(/Cantidad a cobrar/).fill('1');await dialog.getByLabel('Tipo de propina').selectOption('percent');await dialog.getByLabel('Propina voluntaria').fill('10');await dialog.getByLabel('Envío a cobrar (COP)').fill('3000');await dialog.getByLabel('Importe 1 (COP)').fill('10000');await dialog.getByRole('button',{name:'Dividir pago en varios medios'}).click();await dialog.getByRole('group',{name:'Medio de pago 2'}).getByRole('button',{name:'Nequi',exact:true}).click();await dialog.getByLabel('Importe 2 (COP)').fill('10000');
  await page.screenshot({path:`${root}/desktop-split-payment.png`,fullPage:true});await dialog.getByRole('button',{name:'Confirmar cobro'}).click();await expect(dialog.getByRole('heading',{name:'Comprobante interno'})).toBeVisible();await expect(dialog).toContainText('16.860');await expect(dialog).toContainText('Cliente E2E');await expect(dialog).toContainText('Descuento: $ 1.400');await expect(dialog).toContainText('3.140');await page.screenshot({path:`${root}/desktop-split-receipt.png`,fullPage:true});await page.keyboard.press('Escape');await expect(page.getByRole('region',{name:'Pedido'})).toContainText('1 × Batido');
  await page.reload();await expect(page.getByRole('region',{name:'Pedido'})).toContainText('1 × Batido');await nav('Comandas');await expect(page.locator('#pos-main')).toContainText('Sin hielo');await page.screenshot({path:`${root}/desktop-comanda.png`,fullPage:true});
  await page.getByRole('button',{name:'Reimprimir'}).first().click();await expect(page.getByRole('dialog').getByRole('heading',{name:'COMANDA',exact:true})).toBeVisible();await expect(page.getByRole('dialog')).toContainText('3 × Batido');await page.keyboard.press('Escape');
  await nav('Comprobantes');await page.getByRole('button',{name:'Devolver',exact:true}).first().click();await dialog.getByLabel('Propina a devolver (COP)').fill('1260');await dialog.getByLabel('Domicilio a devolver (COP)').fill('1000');await dialog.getByRole('button',{name:'Devolver total en efectivo'}).click();await dialog.getByLabel('Motivo de devolución').fill('Propina y domicilio devueltos');await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();const refundsAxe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();expect(refundsAxe.violations.map(v=>v.id)).toEqual([]);await page.screenshot({path:`${root}/mobile-refund.png`,fullPage:true});await dialog.getByRole('button',{name:'Confirmar devolución'}).click();await expect(dialog).not.toBeVisible();await expect(page.locator('#pos-main')).toContainText('Devoluciones registradas');
  await page.getByRole('button',{name:'Sincronizar',exact:true}).click();await expect(page.locator('.pos-sync')).toContainText('0 pendientes');await nav('Turno');await expect(page.locator('.pos-shift')).toContainText('54.600');await expect(page.locator('.pos-shift')).toContainText('Domicilio neto');await page.screenshot({path:`${root}/mobile-shift.png`,fullPage:true});
  await page.goto('http://127.0.0.1:4320/');await page.setViewportSize({width:1440,height:1000});await page.getByLabel('Sucursal',{exact:true}).selectOption('centro');await nav('Clientes');await page.getByRole('button',{name:'Ver historia de Cliente E2E'}).click();await expect(dialog).toContainText('16.860');await expect(dialog).toContainText('Devolución');await page.screenshot({path:`${root}/desktop-customer-history.png`,fullPage:true});await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();const customerAxe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();expect(customerAxe.violations.map(v=>v.id)).toEqual([]);await page.screenshot({path:`${root}/mobile-customer-history.png`,fullPage:true});

}
