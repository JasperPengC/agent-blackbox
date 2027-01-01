const STORAGE_KEY = 'bb-panel-layout'

const DEFAULT_TRANSPORT = 148

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

export function defaultPanelLayout({ width, height }) {
  const rail = width <= 1180
    ? clamp(width * 0.15, 160, 196)
    : width <= 1240
      ? 196
      : clamp(width * 0.15, 176, 216)
  const inspector = width <= 1180 ? 304 : width <= 1240 ? 328 : 372
  return { rail, inspector, transport: Math.min(DEFAULT_TRANSPORT, height - 280) }
}

export function normalizePanelLayout(layout, { width, height }) {
  const defaults = defaultPanelLayout({ width, height })
  return {
    rail: clamp(Number(layout?.rail) || defaults.rail, 160, 320),
    inspector: clamp(Number(layout?.inspector) || defaults.inspector, 280, 480),
    transport: clamp(Number(layout?.transport) || defaults.transport, 112, Math.max(112, Math.min(360, height - 240))),
  }
}

function readLayout() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
  } catch {
    return null
  }
}

function saveLayout(layout) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(layout))
  } catch {
    // Private browsing can block localStorage; resizing still works for this page.
  }
}

function installSplitter({ main, key, label, orientation, position, readValue, valueFromPointer, setValue, defaultValue }) {
  const handle = document.createElement('div')
  handle.className = `panel-splitter panel-splitter-${key}`
  handle.setAttribute('role', 'separator')
  handle.setAttribute('aria-orientation', orientation)
  handle.setAttribute('aria-label', label)
  handle.setAttribute('aria-controls', key === 'rail' ? 'main' : key === 'inspector' ? 'main' : 'timeline')
  handle.setAttribute('tabindex', '0')
  handle.dataset.tip = `${label}；方向键微调，Home 恢复默认`
  handle.dataset.tipPos = key === 'transport' ? 'top' : 'right'
  main.appendChild(handle)

  const updateA11y = () => {
    const value = readValue()
    handle.setAttribute('aria-valuenow', String(Math.round(value)))
    handle.setAttribute('aria-valuetext', `${Math.round(value)} 像素`)
  }

  let pointerId = null
  const endDrag = (event) => {
    if (pointerId === null || event.pointerId !== pointerId) return
    pointerId = null
    document.body.classList.remove('panel-resizing')
    delete document.body.dataset.resizeAxis
    saveLayout(window.__bbPanelLayout)
  }

  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !event.isPrimary) return
    pointerId = event.pointerId
    handle.setPointerCapture(pointerId)
    document.body.classList.add('panel-resizing')
    document.body.dataset.resizeAxis = orientation === 'vertical' ? 'col' : 'row'
    event.preventDefault()
  })
  handle.addEventListener('pointermove', (event) => {
    if (pointerId === null || event.pointerId !== pointerId) return
    setValue(valueFromPointer(event))
    updateA11y()
  })
  handle.addEventListener('pointerup', endDrag)
  handle.addEventListener('pointercancel', endDrag)
  handle.addEventListener('lostpointercapture', endDrag)

  handle.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 48 : 16
    const increase = (orientation === 'vertical' && key === 'inspector')
      ? event.key === 'ArrowLeft'
      : orientation === 'vertical'
        ? event.key === 'ArrowRight'
        : event.key === 'ArrowUp'
    const decrease = orientation === 'vertical'
      ? event.key === (key === 'inspector' ? 'ArrowRight' : 'ArrowLeft')
      : event.key === 'ArrowDown'
    if (event.key === 'Home') {
      setValue(defaultValue())
    } else if (event.key === 'End') {
      setValue(position().max)
    } else if (increase) {
      setValue(readValue() + step)
    } else if (decrease) {
      setValue(readValue() - step)
    } else {
      return
    }
    event.preventDefault()
    updateA11y()
    saveLayout(window.__bbPanelLayout)
  })

  const updateBounds = () => {
    const bounds = position()
    handle.setAttribute('aria-valuemin', String(bounds.min))
    handle.setAttribute('aria-valuemax', String(bounds.max))
    setValue(readValue())
    updateA11y()
  }
  updateBounds()
  return updateBounds
}

export function installPanelResize() {
  const main = document.querySelector('#main')
  if (!main || main.dataset.panelResizeReady) return
  main.dataset.panelResizeReady = 'true'

  let layout = normalizePanelLayout(readLayout(), { width: window.innerWidth, height: window.innerHeight })
  window.__bbPanelLayout = layout

  const setValue = (key, value) => {
    layout = normalizePanelLayout({ ...layout, [key]: value }, { width: window.innerWidth, height: window.innerHeight })
    window.__bbPanelLayout = layout
    if (key === 'transport') document.documentElement.style.setProperty('--transport-height', `${layout.transport}px`)
    else main.style.setProperty(`--${key}-size`, `${layout[key]}px`)
  }

  const boundsFor = (key) => {
    if (key === 'rail') return { min: 160, max: 320 }
    if (key === 'inspector') return { min: 280, max: Math.max(280, Math.min(480, window.innerWidth - layout.rail - 420)) }
    return { min: 112, max: Math.max(112, Math.min(360, window.innerHeight - 240)) }
  }

  const setAndClamp = (key, value) => {
    const { min, max } = boundsFor(key)
    setValue(key, clamp(value, min, max))
  }

  const applyLayout = () => {
    setValue('rail', layout.rail)
    setValue('inspector', layout.inspector)
    setValue('transport', layout.transport)
  }
  applyLayout()

  const splitters = [
    installSplitter({
      main, key: 'rail', label: '调整左侧指标面板宽度', orientation: 'vertical',
      position: () => boundsFor('rail'), readValue: () => layout.rail,
      valueFromPointer: (event) => event.clientX - main.getBoundingClientRect().left,
      setValue: (value) => setAndClamp('rail', value), defaultValue: () => defaultPanelLayout({ width: window.innerWidth, height: window.innerHeight }).rail,
    }),
    installSplitter({
      main, key: 'inspector', label: '调整右侧事件面板宽度', orientation: 'vertical',
      position: () => boundsFor('inspector'), readValue: () => layout.inspector,
      valueFromPointer: (event) => main.getBoundingClientRect().right - event.clientX,
      setValue: (value) => setAndClamp('inspector', value), defaultValue: () => defaultPanelLayout({ width: window.innerWidth, height: window.innerHeight }).inspector,
    }),
    installSplitter({
      main, key: 'transport', label: '调整下方时间线高度', orientation: 'horizontal',
      position: () => boundsFor('transport'), readValue: () => layout.transport,
      valueFromPointer: (event) => window.innerHeight - event.clientY,
      setValue: (value) => setAndClamp('transport', value), defaultValue: () => defaultPanelLayout({ width: window.innerWidth, height: window.innerHeight }).transport,
    }),
  ]

  window.addEventListener('resize', () => {
    layout = normalizePanelLayout(layout, { width: window.innerWidth, height: window.innerHeight })
    window.__bbPanelLayout = layout
    applyLayout()
    for (const updateBounds of splitters) updateBounds()
  }, { passive: true })
}
