import { contextBridge, ipcRenderer } from 'electron'
import type { Api } from '../shared/types'

// Every call goes through the { ok, data | error } envelope from the main
// process; unwrap it here so the renderer gets clean promises that reject
// with a readable Thai error message.
async function call<T>(channel: string, payload?: unknown): Promise<T> {
  const res = (await ipcRenderer.invoke(channel, payload)) as
    | { ok: true; data: T }
    | { ok: false; error: string }
  if (!res.ok) throw new Error(res.error)
  return res.data
}

const api: Api = {
  auth: {
    login: (username, password) => call('auth:login', { username, password }),
    logout: () => call('auth:logout'),
    isFirstRun: () => call('auth:isFirstRun')
  },
  lookups: {
    categories: () => call('lookups:categories'),
    addCategory: (name) => call('lookups:addCategory', name),
    locations: () => call('lookups:locations'),
    suppliers: () => call('lookups:suppliers'),
    roles: () => call('lookups:roles')
  },
  products: {
    list: () => call('products:list'),
    save: (payload) => call('products:save', payload)
  },
  receiving: {
    nextDocNumber: () => call('receiving:nextDocNumber'),
    post: (payload) => call('receiving:post', payload)
  },
  stocktake: {
    nextDocNumber: () => call('stocktake:nextDocNumber'),
    save: (payload) => call('stocktake:save', payload),
    recordPrinted: (payload) => call('stocktake:recordPrinted', payload),
    pending: () => call('stocktake:pending')
  },
  transfer: {
    nextDocNumber: () => call('transfer:nextDocNumber'),
    post: (payload) => call('transfer:post', payload)
  },
  users: {
    list: () => call('users:list'),
    create: (data) => call('users:create', data),
    setActive: (id, active) => call('users:setActive', { id, active }),
    resetPassword: (id, newPassword) => call('users:resetPassword', { id, newPassword })
  },
  db: {
    export: () => call('db:export'),
    import: () => call('db:import')
  },
  history: {
    list: () => call('history:list'),
    sessions: () => call('history:sessions'),
    sessionLines: (sessionId) => call('history:sessionLines', sessionId),
    amendSession: (payload) => call('history:amendSession', payload)
  },
  exchange: {
    exportCatalog: () => call('exchange:exportCatalog'),
    pickBatch: () => call('exchange:pickBatch'),
    apply: (filePath) => call('exchange:apply', filePath),
    history: () => call('exchange:history')
  },
  print: {
    listPrinters: () => call('print:listPrinters'),
    run: (opts) => call('print:run', opts),
    toPdf: (opts) => call('print:toPdf', opts)
  },
  zones: {
    list: () => call('zones:list'),
    products: (zoneId) => call('zones:products', zoneId),
    search: (query) => call('zones:search', query),
    assign: (payload) => call('zones:assign', payload),
    assignMany: (payload) => call('zones:assignMany', payload),
    unassign: (payload) => call('zones:unassign', payload),
    setNote: (payload) => call('zones:setNote', payload)
  },
  catalog: {
    pickFile: () => call('catalog:pickFile'),
    apply: (payload) => call('catalog:apply', payload),
    history: () => call('catalog:history')
  },
  sales: {
    nextNumbers: () => call('sales:nextNumbers'),
    list: (filter) => call('sales:list', filter),
    get: (id) => call('sales:get', id),
    save: (payload) => call('sales:save', payload),
    void: (payload) => call('sales:void', payload),
    restore: (id) => call('sales:restore', id),
    moveDate: (payload) => call('sales:moveDate', payload),
    transfers: (filter) => call('sales:transfers', filter),
    setTransferStatus: (payload) => call('sales:setTransferStatus', payload),
    day: (date) => call('sales:day', date),
    saveClose: (payload) => call('sales:saveClose', payload),
    ownerCheck: (payload) => call('sales:ownerCheck', payload),
    years: () => call('sales:years'),
    monthly: (year) => call('sales:monthly', year),
    daily: (payload) => call('sales:daily', payload),
    topProducts: (payload) => call('sales:topProducts', payload),
    productTrend: (payload) => call('sales:productTrend', payload)
  },
  saleStock: {
    get: () => call('saleStock:get'),
    set: (payload) => call('saleStock:set', payload)
  },
  expenses: {
    day: (date) => call('expenses:day', date),
    save: (payload) => call('expenses:save', payload),
    void: (payload) => call('expenses:void', payload),
    restore: (id) => call('expenses:restore', id),
    payees: (category) => call('expenses:payees', category),
    advances: (payload) => call('expenses:advances', payload),
    advanceYears: () => call('expenses:advanceYears')
  },
  customers: {
    list: () => call('customers:list'),
    phoneFixes: () => call('customers:phoneFixes'),
    applyPhoneFixes: (payload) => call('customers:applyPhoneFixes', payload)
  },
  names: {
    pending: (filter) => call('names:pending', filter),
    apply: (payload) => call('names:apply', payload),
    skip: (payload) => call('names:skip', payload),
    items: () => call('names:items'),
    renameItem: (payload) => call('names:renameItem', payload),
    updateItem: (payload) => call('names:updateItem', payload),
    undo: (payload) => call('names:undo', payload),
    searchIndex: () => call('names:searchIndex')
  },
  orders: {
    nextNumber: (bookType) => call('orders:nextNumber', bookType),
    reserveNumbers: (payload) => call('orders:reserveNumbers', payload),
    save: (payload) => call('orders:save', payload),
    list: () => call('orders:list'),
    get: (id) => call('orders:get', id)
  }
}

contextBridge.exposeInMainWorld('api', api)
