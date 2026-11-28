window.__ModuleLoader__.load({
  id: 'dsh-drag-out',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    /** The delivery card and the Host half share one route: coordinates in, an address out. */
    const NS = 'dsh-drag-out'
    const RESOLVE_ROUTE = '/api/drag-out.resolve'
    const STYLE_ID = 'ddo-style'
    const DRAG_THRESHOLD = 4
    const SETTLE_MS = 1600

    /** Prepared drag handles survive card remounts; keyed by the card actionUrl. */
    const WARM_CACHE = new Map()

    /**
     * React is a platform seed word; the guard keeps an unfamiliar module table
     * from throwing at load time and blanking the delivery card.
     */
    let React = null
    try {
      React = require('react')
    } catch {
      React = null
    }

    const h = (type, props, ...children) => {
      if (React && typeof React.createElement === 'function') return React.createElement(type, props, ...children)
      return { type, props: { ...(props ?? {}), children: children.length > 1 ? children : children[0] } }
    }

    /** Base for the grip: a real React class when React is seeded, a stub otherwise. */
    const Base = (() => {
      if (React && typeof React.Component === 'function') return React.Component
      return class {
        constructor(props) {
          this.props = props ?? {}
          this.state = {}
        }
        setState(next) {
          this.state = { ...this.state, ...(typeof next === 'function' ? next(this.state) : next) }
        }
      }
    })()

    // ---------------------------------------------------------------------
    // Styles. Everything is currentColor plus translucent greys, so the grip
    // follows the active light/dark theme instead of pinning a palette.
    // ---------------------------------------------------------------------
    const STYLES = `
      .ddo-grip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex: none;
        height: 22px;
        padding: 0 7px;
        border-radius: 6px;
        border: 1px solid rgba(127, 127, 127, .28);
        background: rgba(127, 127, 127, .10);
        color: inherit;
        font-family: inherit;
        font-size: 11px;
        line-height: 1;
        cursor: grab;
        user-select: none;
        -webkit-user-select: none;
        touch-action: none;
        opacity: .85;
        transition: background .12s ease, opacity .12s ease, border-color .12s ease;
      }
      .ddo-grip:hover { background: rgba(127, 127, 127, .20); opacity: 1; }
      .ddo-grip.ddo-dragging { cursor: grabbing; background: rgba(127, 127, 127, .26); opacity: 1; }
      .ddo-grip.ddo-ready { border-color: rgba(46, 158, 91, .55); }
      .ddo-grip.ddo-ready .ddo-text::before { content: '●'; color: #2e9e5b; margin-right: 4px; font-size: 9px; }
      .ddo-grip.ddo-preparing { cursor: progress; opacity: .7; }
      .ddo-grip.ddo-error { border-color: rgba(229, 72, 77, .55); color: rgba(229, 72, 77, .95); }
      .ddo-glyph { width: 8px; height: 12px; flex: none; display: block; opacity: .8; }
      .ddo-glyph circle { fill: currentColor; }
      .ddo-text { white-space: nowrap; }
    `

    function ensureStyle() {
      if (typeof document === 'undefined') return
      if (document.getElementById(STYLE_ID)) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.textContent = STYLES
      const head = document.head ?? document.documentElement
      if (head) head.appendChild(style)
    }

    /** Plugin context, kept so the app's own file-drag service can be looked up late. */
    let pluginCtx = null

    /**
     * The app's own `fileDrag` service (DSH 0.2.2-rc.3+), when it is mounted.
     * Looked up on demand: entry order decides who provides it first.
     */
    function sharedFileDrag() {
      if (pluginCtx === null) return null
      try {
        const service = typeof pluginCtx.get === 'function' ? pluginCtx.get('fileDrag') : undefined
        if (service !== null && typeof service === 'object' && typeof service.actions?.prepare === 'function') {
          return service
        }
      } catch {
        // not mounted on this build
      }
      return null
    }

    /** Byte route: the same delivered file, read back for a pathless drag. */
    const BYTES_ROUTE = '/api/drag-out.bytes'

    // ---------------------------------------------------------------------
    // Desktop capability. The Electron shell exposes dshDesktop.fileDrag only
    // on its own dsh-app:// origin, so a plain browser tab renders nothing.
    // ---------------------------------------------------------------------
    function desktopDrag() {
      if (typeof window === 'undefined') return null
      const api = window.dshDesktop && window.dshDesktop.fileDrag
      if (!api) return null
      if (typeof api.prepare !== 'function' || typeof api.start !== 'function') return null
      return api
    }

    const FALLBACK = {
      label: '拖出',
      hint: '按住拖到微信、Word 等应用',
      preparing: '准备中…',
      error: '拖出失败',
    }

    function translator(seat) {
      return (key) => {
        if (typeof seat === 'function') {
          const text = seat(key)
          if (typeof text === 'string' && text.length > 0 && text !== key) return text
        }
        return FALLBACK[key] ?? key
      }
    }

    // ---------------------------------------------------------------------
    // Coordinates. The delivery card hands this slot an actionUrl, the
    // authenticated present route for exactly one delivered file. The desktop
    // half refuses anything without a Session, so parse it and never guess.
    // ---------------------------------------------------------------------
    function coordinatesOf(actionUrl) {
      if (typeof actionUrl !== 'string') return null
      const at = actionUrl.indexOf('?')
      if (at === -1) return null
      let params
      try {
        params = new URLSearchParams(actionUrl.slice(at + 1))
      } catch {
        return null
      }
      const sessionId = params.get('sessionId')
      const seq = coordinate(params.get('seq'))
      const index = coordinate(params.get('index'))
      if (typeof sessionId !== 'string' || sessionId.length === 0 || seq === null || index === null) return null
      return { sessionId, seq, index }
    }

    function coordinate(value) {
      if (typeof value !== 'string' || !/^\d+$/u.test(value)) return null
      const number = Number(value)
      return Number.isSafeInteger(number) ? number : null
    }

    let counter = 0

    function requestId() {
      try {
        if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
      } catch {
        // fall through to the counter
      }
      counter += 1
      return `ddo-${Date.now().toString(36)}-${counter}`
    }

    /**
     * Turn this card's coordinates into something the shell can drag.
     *
     * Two backends, in order:
     *  - `shell`: hand the desktop shell the file's own path, so the drag carries
     *    the real file with zero copies. Fast, but the shell rebuilds the drag
     *    name from `mediaType` and refuses the gesture when that rebuild no
     *    longer equals the file on disk.
     *  - `service`: drive the app's own `fileDrag` service with the byte route.
     *    A byte drag has no path to match, so it survives any name rewrite.
     */
    async function prepareHandle(api, actionUrl, id) {
      const coordinates = coordinatesOf(actionUrl)
      if (coordinates === null) throw new Error('dsh-drag-out: the card carried no coordinates')
      const query = new URLSearchParams({
        sessionId: coordinates.sessionId,
        seq: String(coordinates.seq),
        index: String(coordinates.index),
      })
      const response = await fetch(`${RESOLVE_ROUTE}?${query.toString()}`, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { accept: 'application/json' },
      })
      if (!response.ok) throw new Error(`dsh-drag-out: the Host did not resolve the file (${response.status})`)
      const value = await response.json()
      if (typeof value !== 'object' || value === null) throw new Error('dsh-drag-out: unusable resolution')
      if (typeof value.address !== 'string' || value.address.length === 0) throw new Error('dsh-drag-out: unusable address')
      if (typeof value.name !== 'string' || value.name.length === 0) throw new Error('dsh-drag-out: unusable name')
      const mediaType =
        typeof value.mediaType === 'string' && value.mediaType.length > 0
          ? value.mediaType
          : 'application/octet-stream'
      const extension =
        typeof value.extension === 'string' && /^[A-Za-z\d_-]+$/u.test(value.extension)
          ? value.extension
          : undefined

      if (api !== null) {
        let chosen = null
        const claim = (prepared) => {
          if (chosen !== null) {
            releasePrepared(prepared)
            throw new Error('dsh-drag-out: another preparation won')
          }
          chosen = prepared
          return prepared
        }
        const attempts = []

        const shellId = requestId()
        attempts.push((async () => {
          const source = { kind: 'resource', address: value.address, mediaType, name: value.name }
          if (extension !== undefined) source.outputExtension = extension
          const handle = await api.prepare(source, shellId)
          if (typeof handle !== 'string' || handle.length === 0) throw new Error('dsh-drag-out: empty shell handle')
          return claim({ backend: 'shell', api, id: shellId, handle })
        })())

        const bytesId = requestId()
        attempts.push((async () => {
          const body = await fetch(`${BYTES_ROUTE}?${query.toString()}`, {
            credentials: 'same-origin',
            cache: 'no-store',
          })
          if (!body.ok) throw new Error(`dsh-drag-out: byte route ${body.status}`)
          const buffer = await body.arrayBuffer()
          const source = { kind: 'bytes', bytes: new Uint8Array(buffer), mediaType, name: value.name }
          if (extension !== undefined) source.outputExtension = extension
          const handle = await api.prepare(source, bytesId)
          if (typeof handle !== 'string' || handle.length === 0) throw new Error('dsh-drag-out: empty byte handle')
          return claim({ backend: 'shell', api, id: bytesId, handle })
        })())

        try {
          return await Promise.any(attempts)
        } catch {
          // both attempts failed; fall through to the service backend
        }
      }

      // Fallback B: drive the app's own service with the byte route.
      if (sharedFileDrag() !== null) {
        const service = sharedFileDrag()
        const controller = new AbortController()
        const transfer = await service.actions.prepare(
          {
            kind: 'url',
            url: `${BYTES_ROUTE}?${query.toString()}`,
            name: value.name,
            mediaType,
            ...(extension === undefined ? {} : { outputExtension: extension }),
          },
          controller.signal,
        )
        if (transfer !== null && typeof transfer === 'object' && typeof transfer.start === 'function') {
          return { backend: 'service', service, transfer, controller }
        }
      }

      throw new Error('dsh-drag-out: the desktop shell refused this file (the drag name no longer matches it)')
    }

    /**
     * Start whichever backend the preparation settled on.
     * @param prepared - value returned by `prepareHandle`.
     * @returns whether a drag really began.
     */
    function startPrepared(prepared) {
      if (prepared.backend === 'shell') return prepared.api.start(prepared.handle)
      // The service fires the native drag itself; its own overlay reports failures.
      prepared.transfer.start()
      return true
    }

    /**
     * Give a prepared drag back without starting it.
     * @param prepared - value returned by `prepareHandle`.
     */
    function releasePrepared(prepared) {
      if (prepared === null || prepared === undefined) return
      try {
        if (prepared.backend === 'shell') {
          quiet(prepared.api.release(prepared.handle))
        } else {
          prepared.transfer.release()
          prepared.controller?.abort()
        }
      } catch {
        // the shell already forgot this handle
      }
    }

    function quiet(outcome) {
      if (outcome && typeof outcome.catch === 'function') outcome.catch(() => {})
    }

    function cancelQuietly(api, id) {
      if (api === null || typeof id !== 'string') return
      try {
        quiet(api.cancel(id))
      } catch {
        // the shell already forgot this request
      }
    }

    // ---------------------------------------------------------------------
    // The grip. A click must keep opening the preview, so the gesture only
    // leaves the button once the pointer actually travels. The handle is
    // warmed on press and released again if the pointer comes up un-dragged.
    // ---------------------------------------------------------------------
    class DragOutAction extends Base {
      constructor(props) {
        super(props)
        this.state = { phase: 'idle', fastReady: false, warmReady: false, warmMs: 0, warmChannel: '', fastError: '', warmError: '' }
        this.fastFile = null
        this.fastUrl = ''
        this.gesture = null
        this.timer = null
        this.alive = false
        this.node = null
        this.card = null
        this.warm = null
        this.longTimer = null
        this.suppressClick = false
      }

      componentDidMount() {
        this.alive = true
        ensureStyle()
        this.warmCard()
        this.card = this.node && this.node.closest ? this.node.closest('[data-presented-file]') : null
        this.fetchFastFile()
        window.addEventListener('focus', this.nudge)
        document.addEventListener('pointermove', this.nudge, true)
        if (this.card !== null) {
          this.card.addEventListener('pointerenter', this.cardEnter, true)
          this.card.addEventListener('pointerdown', this.cardDown, true)
          this.card.addEventListener('click', this.cardClick, true)
          window.addEventListener('pointerup', this.cardUp, true)
          window.addEventListener('pointercancel', this.cardUp, true)
        }
      }

      componentDidUpdate(previous) {
        // Host availability and actionUrl can arrive after the first render.
        // Warm again when they change instead of waiting for a hover.
        if (previous.actionUrl !== this.props.actionUrl || previous.available !== this.props.available) {
          this.warmCard()
          this.fetchFastFile()
        }
      }

      componentWillUnmount() {
        this.alive = false
        if (this.timer !== null) {
          clearTimeout(this.timer)
          this.timer = null
        }
        this.clearLong()
        // Keep the module-level warm entry alive; a remounted card reuses it.
        this.warm = null
        if (this.card !== null) {
          this.card.removeEventListener('pointerenter', this.cardEnter, true)
          this.card.removeEventListener('pointerdown', this.cardDown, true)
          this.card.removeEventListener('click', this.cardClick, true)
          window.removeEventListener('pointerup', this.cardUp, true)
          window.removeEventListener('pointercancel', this.cardUp, true)
          window.removeEventListener('focus', this.nudge)
          document.removeEventListener('pointermove', this.nudge, true)
          this.card = null
        }
        const current = this.gesture
        this.gesture = null
        if (current !== null) {
          current.cancelled = true
          if (current.prepared !== null && current.warm === null) releasePrepared(current.prepared)
          current.prepared = null
        }
      }

      settle(phase, detail) {
        if (this.timer !== null) {
          clearTimeout(this.timer)
          this.timer = null
        }
        if (!this.alive) return
        this.setState({ phase, detail: phase === 'error' ? String(detail ?? '') : '' })
        if (phase === 'error') {
          this.timer = setTimeout(() => {
            this.timer = null
            if (this.alive) this.setState({ phase: 'idle', detail: '' })
          }, SETTLE_MS)
        }
      }

      clearLong = () => {
        if (this.longTimer !== null) {
          clearTimeout(this.longTimer)
          this.longTimer = null
        }
      }

      releaseWarm = () => {
        const warm = this.warm
        this.warm = null
        if (warm === null) return
        warm.cancelled = true
        releasePrepared(warm.prepared)
        cancelQuietly(desktopDrag(), warm.id)
        if (WARM_CACHE.get(warm.actionUrl) === warm) WARM_CACHE.delete(warm.actionUrl)
      }

      markWarm = (warm, ms) => {
        if (!this.alive || warm === null || warm.prepared === null) return
        if (this.props.actionUrl !== warm.actionUrl) return
        this.setState({ warmReady: true, warmMs: ms, warmChannel: 'native' })
      }

      warmCard = () => {
        const { actionUrl, available } = this.props
        if (available === false || typeof actionUrl !== 'string') return
        const cached = WARM_CACHE.get(actionUrl)
        if (cached !== undefined && !cached.cancelled) {
          this.warm = cached
          if (cached.prepared !== null) this.markWarm(cached, 0)
          else cached.promise.then(() => this.markWarm(cached, 0), () => {})
          return
        }
        const api = desktopDrag()
        if (api === null && sharedFileDrag() === null) return
        const id = requestId()
        const warm = { id, actionUrl, prepared: null, cancelled: false, promise: null }
        this.warm = warm
        WARM_CACHE.set(actionUrl, warm)
        const started = typeof performance === 'object' ? performance.now() : Date.now()
        const promise = prepareHandle(api, actionUrl, id)
        warm.promise = promise
        promise.then(
          (prepared) => {
            if (warm.cancelled) {
              releasePrepared(prepared)
              if (WARM_CACHE.get(actionUrl) === warm) WARM_CACHE.delete(actionUrl)
              return
            }
            warm.prepared = prepared
            const now = typeof performance === 'object' ? performance.now() : Date.now()
            this.markWarm(warm, Math.max(0, Math.round(now - started)))
          },
          (error) => {
            if (WARM_CACHE.get(actionUrl) === warm) WARM_CACHE.delete(actionUrl)
            if (this.alive) this.setState({ warmError: error instanceof Error ? error.message : String(error) })
          },
        )
      }

      nudge = () => {
        const now = Date.now()
        if (this.lastNudge !== undefined && now - this.lastNudge < 1000) return
        this.lastNudge = now
        this.warmCard()
        this.fetchFastFile()
      }

      cardEnter = () => {
        this.warmCard()
        this.fetchFastFile()
      }

      fetchFastFile = () => {
        const { actionUrl, available } = this.props
        if (this.fastFile !== null || this.fastPromise !== undefined || available === false || typeof actionUrl !== 'string') return
        const coordinates = coordinatesOf(actionUrl)
        if (coordinates === null) return
        const query = new URLSearchParams({
          sessionId: coordinates.sessionId,
          seq: String(coordinates.seq),
          index: String(coordinates.index),
        })
        this.fastPromise = fetch(`${BYTES_ROUTE}?${query.toString()}`, {
          credentials: 'same-origin',
          cache: 'no-store',
        })
          .then((response) => {
            if (!response.ok) throw new Error('byte route failed')
            return response.arrayBuffer()
          })
          .then((buffer) => {
            const path =
              this.card && this.card.querySelector('.cardPreview')
                ? this.card.querySelector('.cardPreview').getAttribute('title') || ''
                : ''
            const name = path.split(/[\\/]/u).pop() || 'file.apk'
            const dot = name.lastIndexOf('.')
            const extension = dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
            const mime =
              extension === 'apk'
                ? 'application/vnd.android.package-archive'
                : 'application/octet-stream'
            this.fastFile = new File([buffer], name, { type: mime })
            this.fastUrl = location.origin + BYTES_ROUTE + '?' + query.toString()
            if (this.alive) this.setState({ fastReady: true, warmReady: true, warmMs: 0, warmChannel: 'html5' })
          })
          .catch((error) => {
            this.fastPromise = undefined
            if (this.alive) this.setState({ fastError: error instanceof Error ? error.message : String(error) })
          })
      }

      fastDragStart = (event) => {
        if (this.fastFile === null) {
          event.preventDefault()
          return
        }
        try {
          event.dataTransfer.effectAllowed = 'copy'
          event.dataTransfer.items.add(this.fastFile)
        } catch {
          event.preventDefault()
        }
      }

      cardDown = () => {
        // The document-level forwarder below dispatches a real pointerdown to
        // this card's grip. Keeping this no-op avoids preparing twice.
      }

      cardUp = () => {
        this.clearLong()
      }

      cardClick = (event) => {
        if (!this.suppressClick) return
        this.suppressClick = false
        event.preventDefault()
        event.stopPropagation()
      }

      press = (event, passive = false) => {
        const api = desktopDrag()
        const { actionUrl, available } = this.props
        if ((api === null && sharedFileDrag() === null) || available === false || typeof actionUrl !== 'string') return
        if (event.pointerType === 'mouse' && event.button !== 0) return
        if (event.pointerType !== 'mouse' && event.isPrimary === false) return
        if (!passive) {
          event.preventDefault()
          event.stopPropagation()
        }

        const previous = this.gesture
        if (previous !== null) {
          previous.cancelled = true
          releasePrepared(previous.prepared)
          previous.prepared = null
        }

        const warm = this.warm !== null && this.warm.actionUrl === actionUrl && !this.warm.cancelled ? this.warm : null
        const id = warm !== null ? warm.id : requestId()
        const current = { id, cancelled: false, started: false, prepared: null, promise: null, warm }
        this.gesture = current
        const originX = event.clientX
        const originY = event.clientY

        // The card warms this handle on hover/press. Reuse that preparation so
        // the long-press gesture starts the native drag without a fresh wait.
        current.promise = warm !== null ? warm.promise : prepareHandle(api, actionUrl, id)
        if (warm !== null && warm.prepared !== null) current.prepared = warm.prepared
        current.promise.then(
          (prepared) => {
            if (current.cancelled) {
              // A warm entry owns the handle; keep it for the next press.
              if (current.warm === null) releasePrepared(prepared)
              return
            }
            current.prepared = prepared
          },
          () => {},
        )

        const detach = () => {
          window.removeEventListener('pointermove', onMove, true)
          window.removeEventListener('pointerup', onUp, true)
          window.removeEventListener('pointercancel', onUp, true)
        }

        const onMove = (moveEvent) => {
          if (current.cancelled || current.started) return
          if (Math.abs(moveEvent.clientX - originX) + Math.abs(moveEvent.clientY - originY) < DRAG_THRESHOLD) return
          current.started = true
          this.suppressClick = true
          if (current.prepared === null) this.settle('preparing')
          void (async () => {
            try {
              const prepared = current.prepared ?? (await current.promise)
              current.prepared = null
              if (current.cancelled) {
                releasePrepared(prepared)
                return
              }
              if (current.warm !== null) {
                if (WARM_CACHE.get(actionUrl) === current.warm) WARM_CACHE.delete(actionUrl)
                current.warm = null
                if (this.alive) this.setState({ warmReady: false, warmMs: 0 })
              }
              this.settle('dragging')
              // Both backends consume the prepared source whether or not the OS
              // really took the pointer.
              const began = await startPrepared(prepared)
              this.settle(began === true ? 'idle' : 'error', 'the desktop shell did not start the drag')
            } catch (error) {
              this.settle(current.cancelled ? 'idle' : 'error', error instanceof Error ? error.message : '')
            } finally {
              detach()
              if (this.gesture === current) this.gesture = null
            }
          })()
        }

        const onUp = () => {
          current.cancelled = true
          detach()
          if (this.gesture === current) this.gesture = null
          if (current.started) {
            if (current.prepared !== null) {
              releasePrepared(current.prepared)
              current.prepared = null
            }
            if (current.warm !== null) {
              if (WARM_CACHE.get(actionUrl) === current.warm) WARM_CACHE.delete(actionUrl)
              current.warm = null
            }
            cancelQuietly(api, id)
          }
          this.settle('idle')
        }

        window.addEventListener('pointermove', onMove, true)
        window.addEventListener('pointerup', onUp, true)
        window.addEventListener('pointercancel', onUp, true)
      }

      swallow = (event) => {
        event.preventDefault()
        event.stopPropagation()
      }

      render() {
        const api = desktopDrag()
        const { actionUrl, available } = this.props
        if ((api === null && sharedFileDrag() === null) || available === false || typeof actionUrl !== 'string') return null
        const t = translator(this.props.t)
        const phase = this.state.phase ?? 'idle'
        const detail = typeof this.state.detail === 'string' ? this.state.detail : ''
        const warmReady = this.state.warmReady === true
        const warmChannel = typeof this.state.warmChannel === 'string' ? this.state.warmChannel : ''
        const warmMs = typeof this.state.warmMs === 'number' ? this.state.warmMs : 0
        // Native preparation is the proven path; only fall back to HTML5 when
        // the native handle is not the ready channel.
        const useHtml5 = this.state.fastReady === true && warmChannel !== 'native'
        const label = phase === 'preparing' ? t('preparing') : phase === 'error' ? t('error') : t('label')
        const errors = [this.state.fastError, this.state.warmError].filter((value) => typeof value === 'string' && value.length > 0)
        const readyHint = warmReady
          ? warmChannel === 'html5'
            ? '已准备好（HTML5 快速通道），可直接拖出'
            : warmMs > 0
              ? `已准备好（${warmMs}ms），可直接拖出`
              : '已准备好，可直接拖出'
          : t('hint')
        return h(
          'button',
          {
            type: 'button',
            className: `ddo-grip ddo-${phase}${warmReady ? ' ddo-ready' : ''}`,
            // On failure the tooltip carries the real reason, so a report never
            // has to guess why the shell declined.
            title: phase === 'error' ? detail || t('error') : warmReady ? readyHint : errors.length > 0 ? errors.join(' / ') : readyHint,
            'aria-label': t('label'),
            draggable: useHtml5,
            ref: (node) => {
              this.node = node
            },
            onPointerEnter: this.cardEnter,
            onPointerDown: useHtml5 ? undefined : this.press,
            onDragStart: this.fastDragStart,
            onClick: this.swallow,
          },
          h(
            'svg',
            { className: 'ddo-glyph', viewBox: '0 0 8 12', 'aria-hidden': 'true', focusable: 'false' },
            h('circle', { cx: 2, cy: 2, r: 1.15 }),
            h('circle', { cx: 6, cy: 2, r: 1.15 }),
            h('circle', { cx: 2, cy: 6, r: 1.15 }),
            h('circle', { cx: 6, cy: 6, r: 1.15 }),
            h('circle', { cx: 2, cy: 10, r: 1.15 }),
            h('circle', { cx: 6, cy: 10, r: 1.15 }),
          ),
          h('span', { className: 'ddo-text' }, label),
        )
      }
    }

    /** Dictionaries: Chinese is the default here; English keeps the grip readable. */
    const ZH = {
      label: '拖出',
      hint: '按住拖到微信、Word 等应用',
      preparing: '准备中…',
      error: '拖出失败',
    }

    const EN = {
      label: 'Drag out',
      hint: 'Press and drag into WeChat, Word, …',
      preparing: 'Preparing…',
      error: 'Drag failed',
    }

    function gripPointerDown(grip) {
      const propsKey = Object.keys(grip).find((key) => key.startsWith('__reactProps$'))
      if (propsKey !== undefined) {
        const props = grip[propsKey]
        if (props !== null && typeof props === 'object' && typeof props.onPointerDown === 'function') return props.onPointerDown
      }
      const fiberKey = Object.keys(grip).find((key) => key.startsWith('__reactFiber$'))
      let fiber = fiberKey === undefined ? null : grip[fiberKey]
      while (fiber !== null && fiber !== undefined) {
        const props = fiber.memoizedProps
        if (props !== null && typeof props === 'object' && typeof props.onPointerDown === 'function') return props.onPointerDown
        fiber = fiber.return
      }
      return null
    }

    function installCardForwarding(ctx) {
      if (typeof document === 'undefined') return
      const forward = (event) => {
        const target = event.target
        if (!(target instanceof Element)) return
        if (target.closest('.ddo-grip') !== null) return
        const card = target.closest('[data-presented-file]')
        if (card === null) return
        const grip = card.querySelector('.ddo-grip')
        if (grip === null) return
        const handler = gripPointerDown(grip)
        if (handler === null) return
        // The grip's own handler is the proven native drag path. Call it with
        // passive=true so a short click still opens the card preview.
        handler(event, true)
      }
      ctx.effect(() => {
        document.addEventListener('pointerdown', forward, true)
        return () => document.removeEventListener('pointerdown', forward, true)
      }, 'dsh-drag-out: card forwarding')
    }

    function apply(ctx) {
      // DSH 0.2.2-rc.3 ships a file-drag service of its own. Reusing it gives a
      // byte-backed drag path when the shell refuses a path-backed one, and it
      // already renders the app's own failure notice. Older builds have none, so
      // the context is kept and the service looked up per drag, not once here.
      pluginCtx = ctx
      ctx.effect(() => ctx.locale.register(NS, { zh: ZH, en: EN }), 'dsh-drag-out: dictionaries')
      ctx.slots.inject('deliverables.file.actions', () =>
        ctx.slots.register(
          {
            name: 'deliverables.file.actions',
            id: 'drag-out',
            locale: NS,
          },
          DragOutAction,
        ),
      )
    }

    exports.inject = ['slots', 'locale']
    exports.apply = apply

    return module.exports
  },
})
