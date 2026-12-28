import { app, BrowserWindow, Menu } from 'electron'
import { join } from 'path'
import { initDatabase } from './database'
import { registerAuthHandlers } from './ipc/auth'
import { registerLookupHandlers } from './ipc/lookups'
import { registerProductHandlers } from './ipc/products'
import { registerStockHandlers } from './ipc/stock'
import { registerUserHandlers } from './ipc/users'
import { registerBackupHandlers } from './ipc/backup'
import { registerHistoryHandlers } from './ipc/history'
import { registerExchangeHandlers } from './ipc/exchange'
import { registerOrderHandlers } from './ipc/orders'
import { registerSalesHandlers } from './ipc/sales'
import { registerSaleStockHandlers } from './ipc/saleStock'
import { registerExpenseHandlers } from './ipc/expenses'
import { registerItemNameHandlers } from './ipc/itemNames'
import { registerCustomerHandlers } from './ipc/customers'
import { registerPrintHandlers } from './ipc/print'
import { registerZoneHandlers } from './ipc/zones'
import { registerCatalogHandlers } from './ipc/catalog'

const isDev = !!process.env['ELECTRON_RENDERER_URL']

// The app is Thai-only. Pin Chromium's locale so the system time boxes
// (<input type="time">) are 24-hour on every machine — on a Windows set to
// English they showed AM/PM, which slowed down keying bills (v1.6.10). All
// dates and numbers in the UI already name 'th-TH' explicitly.
app.commandLine.appendSwitch('lang', 'th')

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 360,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  win.on('ready-to-show', () => win.show())

  if (isDev) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'] as string)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })

  app.whenReady().then(() => {
    if (!isDev) Menu.setApplicationMenu(null)
    initDatabase()
    registerAuthHandlers()
    registerLookupHandlers()
    registerProductHandlers()
    registerStockHandlers()
    registerUserHandlers()
    registerBackupHandlers()
    registerHistoryHandlers()
    registerExchangeHandlers()
    registerOrderHandlers()
    registerSalesHandlers()
    registerSaleStockHandlers()
    registerExpenseHandlers()
    registerItemNameHandlers()
    registerCustomerHandlers()
    registerPrintHandlers()
    registerZoneHandlers()
    registerCatalogHandlers()
    createWindow()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })

  app.on('window-all-closed', () => {
    app.quit()
  })
}
