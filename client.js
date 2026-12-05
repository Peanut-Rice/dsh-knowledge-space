/**
 * Browser half of dsh-knowledge-space.
 *
 * Registers the sidebar entry ("我的资料空间") and the root main panel it opens.
 * The page is a React application built with plain createElement: spaces list,
 * per-space tabs for files, the Knowledge Wiki, research chat and saved results.
 * All data is loaded from /knowledge-space/api (the Host half), so the plugin
 * keeps no Client-side database of its own.
 */
window.__ModuleLoader__.load({
  id: 'dsh-knowledge-space',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useMemo, useRef, useCallback } = React

    const NS = 'knowledgeSpace'
    const PANEL_ID = 'knowledge-space'
    const API = '/knowledge-space/api'

    const READ_SIZES = [13, 14, 15, 16, 17, 18, 20]
    const READ_SIZE_KEY = 'dsh-knowledge-space:research-read-size'
    const DEFAULT_READ_SIZE = 14
    // 记住上次看到哪儿：从面板切到工作区再回来，应该回到同一个空间、同一个标签页、
    // 同一个研究会话，连草稿和滚动位置都还在。
    const LAST_SPACE_KEY = 'dsh-knowledge-space:last-space'
    const tabKeyOf = spaceId => `dsh-knowledge-space:tab:${spaceId}`
    const wikiKeyOf = spaceId => `dsh-knowledge-space:wiki:${spaceId}`
    const sessionKeyOf = spaceId => `dsh-knowledge-space:session:${spaceId}`
    const draftKeyOf = (spaceId, sessionId) => `dsh-knowledge-space:draft:${spaceId}:${sessionId || 'none'}`
    const scrollKeyOf = (spaceId, sessionId) => `dsh-knowledge-space:scroll:${spaceId}:${sessionId || 'none'}`

    const zh = {
      panel: '我的资料空间',
      panelHint: '个人 AI 研究工作空间',
      newSpace: '新建资料空间',
      spaces: '资料空间',
      name: '名称',
      description: '简介',
      optional: '可选',
      create: '创建',
      cancel: '取消',
      save: '保存',
      saving: '保存中…',
      delete: '删除',
      rename: '重命名',
      edit: '编辑',
      open: '打开',
      back: '返回',
      files: '资料',
      wiki: 'Wiki',
      research: '研究',
      fontSize: '阅读字号',
      fontSmaller: '缩小字号',
      fontLarger: '放大字号',
      results: '成果',
      upload: '上传资料',
      dropHint: '拖拽文件到这里，或点击右上角「上传资料」',
      supported: '支持 PDF、Word(.docx)、Excel(.xlsx)、PowerPoint(.pptx)、TXT、Markdown',
      emptySpaces: '还没有资料空间。创建一个专题空间，上传一批资料，让 AI 整理成可持续维护的知识 Wiki。',
      emptyFiles: '还没有资料。上传文件后会自动解析，并保留页码、段落、工作表行等出处。',
      emptyWiki: '知识 Wiki 还没有生成。先上传资料，再点击「开始加工」。',
      emptySessions: '还没有研究会话。新建一个会话，围绕当前资料空间提问。',
      emptyResults: '还没有保存的成果。在研究对话中可以把回答「保存为成果」。',
      newSession: '新建会话',
      send: '发送',
      thinking: '正在查阅资料并回答…',
      askPlaceholder: '围绕资料空间的内容提问，回答会标注来源（⇧+Enter 换行）',
      saveAsResult: '保存为成果',
      exportResult: '导出 Markdown',
      preview: '预览',
      reparse: '重新解析',
      download: '下载',
      process: '开始加工',
      continueProcess: '继续加工',
      reprocess: '全量重建',
      cancelProcess: '取消加工',
      processing: '加工中',
      ready: '已就绪',
      notProcessed: '未加工',
      failed: '加工失败',
      interrupted: '已中断',
      parsing: '解析中…',
      parsed: '已解析',
      pending: '等待解析',
      parseFailed: '解析失败',
      facts: '事实',
      verified: '已核验',
      entities: '实体',
      conflicts: '冲突',
      questions: '待核实',
      pages: '知识页面',
      index: '知识索引',
      updatedAt: '更新于',
      lastUsed: '最近使用',
      modelReady: '模型',
      modelMissing: '未检测到可用模型，知识加工与研究回答不可用。请在 DSH 设置中选择默认模型。',
      confirmDeleteSpace: '删除资料空间？空间内的原始文件、知识 Wiki、研究会话和成果都会一起删除，且不可恢复。',
      confirmDeleteFile: '删除这个文件？原始文件、解析结果都会删除。',
      confirmDeleteSession: '删除这个研究会话？',
      confirmDeleteResult: '删除这个成果？',
      confirmReprocess: '全量重建会清空已提取的知识并重新加工全部资料，可能需要较长时间和模型调用。继续？',
      noFilesYet: '请先上传资料',
      uploading: '正在上传',
      uploadDone: '上传完成',
      uploadQueued: '已加入加工队列，当前任务结束后自动处理',
      uploaded: '已上传',
      noMessages: '这个会话还没有消息。',
      loadFailed: '加载失败',
      retry: '重试',
      discardDraft: '有未保存的 Wiki 编辑，确定放弃吗？',
      cancelDone: '已取消加工',
      saved: '已保存',
      previewTitle: '文件预览',
      sourceCount: '出处',
      related: '相关页面',
      showMore: '显示更多',
      log: '加工日志',
      versions: '历史版本',
      stats: '统计',
      title: '标题',
      content: '内容',
      close: '关闭',
      errorGeneric: '操作失败',
      fileTooLarge: '文件超过大小上限',
      spaceName: '资料空间名称',
      spaceDesc: '一句话说明这个资料空间的研究主题',
      renameSpace: '编辑资料空间',
      sessionTitle: '会话标题',
      renameSession: '重命名会话',
      resultTitle: '成果标题',
      unsavedHint: '编辑内容后点击保存',
      verified: '已核验',
      pendingFacts: '待核验',
      runsLeft: '预计还需',
      runsUnit: '轮',
      autoContinue: '连续加工到核验完',
      autoLoopOff: '停止连续加工',
      autoLoopStop: '连续加工已停止：本轮没有新进展',
      autoLoopDone: '连续加工完成：没有待核验的事实了',
      openSource: '查看原文',
      recallHint: '没有检索到匹配内容',
      tryTerms: '试试这些原词',
    }

    const en = {
      panel: 'My knowledge space',
      panelHint: 'A personal AI research workspace',
      newSpace: 'New space',
      spaces: 'Spaces',
      name: 'Name',
      description: 'Description',
      optional: 'optional',
      create: 'Create',
      cancel: 'Cancel',
      save: 'Save',
      saving: 'Saving…',
      delete: 'Delete',
      rename: 'Rename',
      edit: 'Edit',
      open: 'Open',
      back: 'Back',
      files: 'Sources',
      wiki: 'Wiki',
      research: 'Research',
      fontSize: 'Reading size',
      fontSmaller: 'Smaller text',
      fontLarger: 'Larger text',
      results: 'Results',
      upload: 'Upload',
      dropHint: 'Drop files here, or use “Upload”.',
      supported: 'PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), TXT, Markdown',
      emptySpaces: 'No spaces yet. Create a topic space, upload a set of sources, and let the AI build a maintainable knowledge wiki.',
      emptyFiles: 'No sources yet. Uploads are parsed automatically, keeping page, paragraph and sheet-row positions.',
      emptyWiki: 'The knowledge wiki is empty. Upload sources first, then start processing.',
      emptySessions: 'No research session yet. Create one and ask about this space.',
      emptyResults: 'No saved results yet. Save an answer from a research session.',
      newSession: 'New session',
      send: 'Send',
      thinking: 'Reading the sources and answering…',
      askPlaceholder: 'Ask about this space; answers cite their sources (⇧+Enter for a new line)',
      saveAsResult: 'Save as result',
      exportResult: 'Export Markdown',
      preview: 'Preview',
      reparse: 'Reparse',
      download: 'Download',
      process: 'Start processing',
      continueProcess: 'Continue',
      reprocess: 'Rebuild all',
      cancelProcess: 'Cancel',
      processing: 'Processing',
      ready: 'Ready',
      notProcessed: 'Not processed',
      failed: 'Failed',
      interrupted: 'Interrupted',
      parsing: 'Parsing…',
      parsed: 'Parsed',
      pending: 'Pending',
      parseFailed: 'Parse failed',
      facts: 'facts',
      verified: 'verified',
      entities: 'entities',
      conflicts: 'conflicts',
      questions: 'open questions',
      pages: 'pages',
      index: 'Index',
      updatedAt: 'Updated',
      lastUsed: 'Last used',
      modelReady: 'Model',
      modelMissing: 'No model available. Pick a default model in DSH settings to enable knowledge processing and research answers.',
      confirmDeleteSpace: 'Delete this space? Its original files, wiki, sessions and results are removed permanently.',
      confirmDeleteFile: 'Delete this file? Its original and parsed content are removed.',
      confirmDeleteSession: 'Delete this research session?',
      confirmDeleteResult: 'Delete this result?',
      confirmReprocess: 'Rebuilding clears extracted knowledge and processes every source again. This can take a while. Continue?',
      noFilesYet: 'Upload a source first',
      uploading: 'Uploading',
      uploadDone: 'Upload complete',
      uploadQueued: 'Queued; processing starts after the current run',
      uploaded: 'Uploaded',
      noMessages: 'This session has no messages yet.',
      loadFailed: 'Failed to load',
      retry: 'Retry',
      discardDraft: 'You have unsaved wiki edits. Discard them?',
      cancelDone: 'Processing cancelled',
      saved: 'Saved',
      previewTitle: 'File preview',
      sourceCount: 'Sources',
      related: 'Related pages',
      showMore: 'Show more',
      log: 'Processing log',
      stats: 'Stats',
      versions: 'Versions',
      title: 'Title',
      content: 'Content',
      close: 'Close',
      errorGeneric: 'Something went wrong',
      fileTooLarge: 'File exceeds the size limit',
      spaceName: 'Space name',
      spaceDesc: 'One sentence about the research topic',
      renameSpace: 'Edit space',
      sessionTitle: 'Session title',
      renameSession: 'Rename session',
      resultTitle: 'Result title',
      unsavedHint: 'Save after editing',
      verified: 'Verified',
      pendingFacts: 'Pending',
      runsLeft: 'About',
      runsUnit: 'runs left',
      autoContinue: 'Keep processing until verified',
      autoLoopOff: 'Stop auto-processing',
      autoLoopStop: 'Auto-processing stopped: no progress this run',
      autoLoopDone: 'Auto-processing finished: nothing left to verify',
      openSource: 'Open source',
      recallHint: 'Nothing matched',
      tryTerms: 'Try these original terms',
    }

    let app = null

    // ------------------------------------------------------------------ icons
    const ICON_PATHS = {
      plus: ['M12 5v14', 'M5 12h14'],
      back: ['M15 18l-6-6 6-6'],
      folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
      file: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5'],
      upload: ['M12 16V4', 'M7 9l5-5 5 5', 'M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3'],
      trash: ['M4 7h16', 'M9 7V5h6v2', 'M6 7l1 13h10l1-13'],
      refresh: ['M20 11a8 8 0 1 0-2 5', 'M20 4v7h-7'],
      edit: ['M4 20h4L19 9l-4-4L4 16z', 'M13 7l4 4'],
      download: ['M12 4v12', 'M7 11l5 5 5-5', 'M4 20h16'],
      close: ['M6 6l12 12', 'M18 6L6 18'],
      book: ['M4 5a2 2 0 0 1 2-2h13v18H6a2 2 0 0 1-2-2z', 'M8 7h7', 'M8 11h7'],
      chat: ['M4 5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4z'],
      spark: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z'],
      eye: ['M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12z', 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z'],
      alert: ['M12 3l9 16H3z', 'M12 9v5', 'M12 17h.01'],
      check: ['M4 12l5 5L20 6'],
      chevron: ['M9 6l6 6-6 6'],
      dots: ['M6 12h.01', 'M12 12h.01', 'M18 12h.01'],
      doc: ['M6 3h8l4 4v14H6z', 'M14 3v4h4', 'M9 12h6', 'M9 16h6'],
      search: ['M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z', 'M20 20l-4-4'],
      clock: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 7v5l3 2'],
    }

    function Icon({ name, size = 16 }) {
      const paths = ICON_PATHS[name] || ICON_PATHS.doc
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          className: 'ks-icon',
        },
        paths.map((d, index) => h('path', { key: index, d })),
      )
    }

    function PanelIcon({ size }) {
      return h(
        'svg',
        { width: size ?? 16, height: size ?? 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
        h('path', { d: 'M4 6.5A2.5 2.5 0 0 1 6.5 4H11l2 2h4.5A2.5 2.5 0 0 1 20 8.5v9A2.5 2.5 0 0 1 17.5 20h-11A2.5 2.5 0 0 1 4 17.5z' }),
        h('path', { d: 'M8 12h8', 'opacity': 0.55 }),
        h('path', { d: 'M8 15.5h5', 'opacity': 0.55 }),
      )
    }

    // ---------------------------------------------------------------- helpers
    function makeT(localeId) {
      const dict = String(localeId || '').toLowerCase().startsWith('zh') ? zh : en
      return key => dict[key] ?? zh[key] ?? key
    }

    function useT() {
      const subscribe = useCallback(fn => app.ctx.locale.subscribe(fn), [])
      const getSnapshot = useCallback(() => app.ctx.locale.getSnapshot().active, [])
      const localeId = React.useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      return useMemo(() => makeT(localeId), [localeId])
    }

    async function request(method, path, body) {
      const init = { method, headers: {} }
      if (body !== undefined) {
        init.headers['content-type'] = 'application/json'
        init.body = JSON.stringify(body)
      }
      const response = await fetch(API + path, init)
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || `${method} ${path} 失败 (${response.status})`)
      return data
    }

    async function uploadOne(spaceId, file) {
      const bytes = await file.arrayBuffer()
      const response = await fetch(`${API}/spaces/${spaceId}/files`, {
        method: 'POST',
        headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name) },
        body: bytes,
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(data.error || `上传失败：${file.name}`)
      return data
    }

    function formatDate(value) {
      if (!value) return '—'
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return '—'
      const pad = number => String(number).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    function formatSize(bytes) {
      const value = Number(bytes) || 0
      if (value < 1024) return `${value} B`
      if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
      return `${(value / 1024 / 1024).toFixed(1)} MB`
    }

    function loadReadSize() {
      try {
        const stored = Number(window.localStorage.getItem(READ_SIZE_KEY))
        if (READ_SIZES.includes(stored)) return stored
      } catch {
        // localStorage can be unavailable (private mode); fall back to the default.
      }
      return DEFAULT_READ_SIZE
    }

    function storeReadSize(size) {
      try {
        window.localStorage.setItem(READ_SIZE_KEY, String(size))
      } catch {
        // Ignore storage failures; the in-memory size still applies for this view.
      }
    }

    function readPref(key, fallback = null) {
      try {
        const raw = window.localStorage.getItem(key)
        return raw === null ? fallback : JSON.parse(raw)
      } catch {
        return fallback
      }
    }

    function writePref(key, value) {
      try {
        if (value === null || value === undefined) window.localStorage.removeItem(key)
        else window.localStorage.setItem(key, JSON.stringify(value))
      } catch {
        // localStorage may be unavailable (private mode); persistence is best-effort.
      }
    }

    function classNames(...values) {
      return values.filter(Boolean).join(' ')
    }

    // ------------------------------------------------------------- primitives
    function Button({ variant = 'secondary', size = 'md', icon, children, onClick, disabled, title, type = 'button', danger }) {
      return h(
        'button',
        {
          type,
          className: classNames('ks-btn', `ks-btn-${variant}`, size === 'sm' && 'ks-btn-sm', danger && 'ks-btn-danger'),
          onClick,
          disabled,
          title,
        },
        icon ? h(Icon, { name: icon, size: 15 }) : null,
        children ? h('span', null, children) : null,
      )
    }

    function IconButton({ icon, label, onClick, disabled, danger }) {
      return h('button', { type: 'button', className: classNames('ks-icon-btn', danger && 'ks-icon-btn-danger'), 'aria-label': label, title: label, onClick, disabled }, h(Icon, { name: icon, size: 16 }))
    }

    function Chip({ tone = 'neutral', children }) {
      return h('span', { className: `ks-chip ks-chip-${tone}` }, children)
    }

    function Spinner({ size = 16 }) {
      return h('span', { className: 'ks-spinner', style: { width: size, height: size }, 'aria-hidden': true })
    }

    function EmptyState({ icon = 'folder', title, hint, action }) {
      return h('div', { className: 'ks-empty' }, h('div', { className: 'ks-empty-icon' }, h(Icon, { name: icon, size: 26 })), h('p', { className: 'ks-empty-title' }, title), hint ? h('p', { className: 'ks-empty-hint' }, hint) : null, action || null)
    }

    function Modal({ title, onClose, children, footer, wide }) {
      useEffect(() => {
        const onKey = event => {
          if (event.key === 'Escape') onClose()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onClose])
      return h(
        'div',
        { className: 'ks-overlay', onMouseDown: event => { if (event.target === event.currentTarget) onClose() } },
        h(
          'div',
          { className: classNames('ks-modal', wide && 'ks-modal-wide'), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
          h('div', { className: 'ks-modal-head' }, h('h2', null, title), h(IconButton, { icon: 'close', label: '关闭', onClick: onClose })),
          h('div', { className: 'ks-modal-body' }, children),
          footer ? h('div', { className: 'ks-modal-foot' }, footer) : null,
        ),
      )
    }

    function ConfirmModal({ title, message, confirmLabel, onConfirm, onClose, danger }) {
      return h(
        Modal,
        { title, onClose, footer: [h(Button, { key: 'cancel', onClick: onClose }, '取消'), h(Button, { key: 'ok', variant: danger ? 'danger' : 'primary', onClick: onConfirm }, confirmLabel || '确认')] },
        h('p', { className: 'ks-confirm-text' }, message),
      )
    }

    function Field({ label, hint, children }) {
      return h('label', { className: 'ks-field' }, h('span', { className: 'ks-field-label' }, label), children, hint ? h('span', { className: 'ks-field-hint' }, hint) : null)
    }

    function Toast({ toast }) {
      if (!toast) return null
      return h('div', { className: classNames('ks-toast', toast.kind === 'error' && 'ks-toast-error'), role: 'status' }, toast.message)
    }

    function ProgressBar({ value, tone }) {
      const percent = Math.max(0, Math.min(100, value || 0))
      return h('div', { className: 'ks-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.round(percent) }, h('div', { className: classNames('ks-progress-fill', tone && `ks-progress-${tone}`), style: { width: `${Math.max(2, percent)}%` } }))
    }

    // -------------------------------------------------------------- markdown
    function inline(text, onWikiLink) {
      const nodes = []
      const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g
      let last = 0
      let match
      let key = 0
      while ((match = pattern.exec(text))) {
        if (match.index > last) nodes.push(text.slice(last, match.index))
        const token = match[0]
        if (token.startsWith('**')) nodes.push(h('strong', { key: key++ }, token.slice(2, -2)))
        else if (token.startsWith('`')) nodes.push(h('code', { key: key++ }, token.slice(1, -1)))
        else if (token.startsWith('*')) nodes.push(h('em', { key: key++ }, token.slice(1, -1)))
        else {
          const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token)
          if (link) {
            const href = link[2]
            const external = /^(https?:|mailto:|#)/i.test(href)
            nodes.push(h('a', {
              key: key++,
              href,
              target: external ? '_blank' : undefined,
              rel: external ? 'noreferrer' : undefined,
              onClick: external || !onWikiLink ? undefined : event => { event.preventDefault(); onWikiLink(href) },
            }, link[1]))
          } else nodes.push(token)
        }
        last = match.index + token.length
      }
      if (last < text.length) nodes.push(text.slice(last))
      return nodes
    }

    function isBlockStart(line) {
      return /^```/.test(line) || /^#{1,6}\s+/.test(line) || /^\s*[-*+]\s+/.test(line) || /^\s*\d+\.\s+/.test(line) || /^>\s?/.test(line) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line) || /^\s*\|.*\|\s*$/.test(line)
    }

    function Markdown({ text, onWikiLink }) {
      const blocks = useMemo(() => {
        const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n')
        const output = []
        let index = 0
        let key = 0
        while (index < lines.length) {
          const line = lines[index]
          if (!line.trim()) { index += 1; continue }
          if (/^```/.test(line)) {
            const language = line.slice(3).trim()
            index += 1
            const code = []
            while (index < lines.length && !/^```/.test(lines[index])) { code.push(lines[index]); index += 1 }
            index += 1
            output.push(h('pre', { key: key++ }, h('code', { className: language ? `language-${language}` : undefined }, code.join('\n'))))
            continue
          }
          if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { output.push(h('hr', { key: key++ })); index += 1; continue }
          const heading = /^(#{1,6})\s+(.*)$/.exec(line)
          if (heading) {
            output.push(h(`h${Math.min(heading[1].length, 6)}`, { key: key++ }, inline(heading[2], onWikiLink)))
            index += 1
            continue
          }
          if (/^>\s?/.test(line)) {
            const quote = []
            while (index < lines.length && /^>\s?/.test(lines[index])) { quote.push(lines[index].replace(/^>\s?/, '')); index += 1 }
            output.push(h('blockquote', { key: key++ }, inline(quote.join(' '), onWikiLink)))
            continue
          }
          if (/^\s*[-*+]\s+/.test(line)) {
            const items = []
            while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) { items.push(lines[index].replace(/^\s*[-*+]\s+/, '')); index += 1 }
            output.push(h('ul', { key: key++ }, items.map((item, itemIndex) => h('li', { key: itemIndex }, inline(item, onWikiLink)))))
            continue
          }
          if (/^\s*\d+\.\s+/.test(line)) {
            const items = []
            while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) { items.push(lines[index].replace(/^\s*\d+\.\s+/, '')); index += 1 }
            output.push(h('ol', { key: key++ }, items.map((item, itemIndex) => h('li', { key: itemIndex }, inline(item, onWikiLink)))))
            continue
          }
          if (/^\s*\|.*\|\s*$/.test(line) && index + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[index + 1])) {
            const rows = [line]
            index += 2
            while (index < lines.length && /^\s*\|.*\|\s*$/.test(lines[index])) { rows.push(lines[index]); index += 1 }
            const cells = row => row.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map(cell => cell.trim())
            output.push(
              h('table', { key: key++ },
                h('thead', null, h('tr', null, cells(rows[0]).map((cell, cellIndex) => h('th', { key: cellIndex }, inline(cell, onWikiLink))))),
                h('tbody', null, rows.slice(1).map((row, rowIndex) => h('tr', { key: rowIndex }, cells(row).map((cell, cellIndex) => h('td', { key: cellIndex }, inline(cell, onWikiLink)))))),
              ),
            )
            continue
          }
          const paragraph = []
          while (index < lines.length && lines[index].trim() && !isBlockStart(lines[index])) { paragraph.push(lines[index]); index += 1 }
          if (paragraph.length === 0) { index += 1; continue }
          output.push(h('p', { key: key++ }, inline(paragraph.join(' '), onWikiLink)))
        }
        return output
      }, [text, onWikiLink])
      return h('div', { className: 'ks-md' }, blocks)
    }

    // ------------------------------------------------------------ root / list
    function KnowledgeSpaceApp() {
      const t = useT()
      const [state, setState] = useState({ phase: 'loading', spaces: [], model: null, limits: { maxFileBytes: 50 * 1024 * 1024 } })
      const [view, setView] = useState(() => {
        const lastSpace = readPref(LAST_SPACE_KEY, null)
        return lastSpace ? { kind: 'space', id: lastSpace } : { kind: 'list' }
      })
      const [toast, setToast] = useState(null)
      const [createOpen, setCreateOpen] = useState(false)
      const toastTimer = useRef(null)

      const notify = useCallback((message, kind = 'ok') => {
        setToast({ message, kind })
        if (toastTimer.current) clearTimeout(toastTimer.current)
        toastTimer.current = setTimeout(() => setToast(null), 4200)
      }, [])

      const loadState = useCallback(async () => {
        try {
          const data = await request('GET', '/state')
          setState(previous => ({ ...previous, phase: 'ready', spaces: data.spaces, model: data.model, limits: data.limits }))
        } catch (error) {
          setState(previous => ({ ...previous, phase: 'error' }))
          notify(error.message || t('errorGeneric'), 'error')
        }
      }, [notify, t])

      useEffect(() => { void loadState() }, [loadState])

      useEffect(() => () => { if (toastTimer.current) clearTimeout(toastTimer.current) }, [])

      const openSpace = id => {
        writePref(LAST_SPACE_KEY, id)
        setView({ kind: 'space', id })
        void loadState()
      }

      const backToList = () => {
        writePref(LAST_SPACE_KEY, null)
        setView({ kind: 'list' })
        void loadState()
      }

      // 上次打开的空间可能已被删除：回到列表，别停在一个打不开的页面。
      useEffect(() => {
        if (state.phase !== 'ready' || view.kind !== 'space') return
        if (state.spaces.some(space => space.id === view.id)) return
        writePref(LAST_SPACE_KEY, null)
        setView({ kind: 'list' })
      }, [state.phase, state.spaces, view])

      if (view.kind === 'space') {
        return h(
          React.Fragment,
          null,
          h(SpaceView, { id: view.id, onBack: backToList, notify }),
          h(Toast, { toast }),
        )
      }

      return h(
        'div',
        { className: 'ks-page' },
        h(
          'header',
          { className: 'ks-page-head' },
          h('div', null, h('h1', { className: 'ks-title' }, t('panel')), h('p', { className: 'ks-subtitle' }, t('panelHint'))),
          h('div', { className: 'ks-head-actions' }, h(Button, { variant: 'primary', icon: 'plus', onClick: () => setCreateOpen(true) }, t('newSpace'))),
        ),
        state.model && !state.model.available ? h('div', { className: 'ks-banner ks-banner-warn' }, h(Icon, { name: 'alert', size: 16 }), h('span', null, t('modelMissing'))) : null,
        state.phase === 'loading'
          ? h('div', { className: 'ks-loading' }, h(Spinner, { size: 18 }), ' 正在加载…')
          : state.phase === 'error'
            ? h('div', { className: 'ks-banner ks-banner-warn' },
                h(Icon, { name: 'alert', size: 16 }),
                h('span', { className: 'ks-grow' }, t('loadFailed')),
                h(Button, { size: 'sm', onClick: () => { setState(previous => ({ ...previous, phase: 'loading' })); void loadState() } }, t('retry')),
              )
            : state.spaces.length === 0
              ? h(EmptyState, { icon: 'folder', title: t('spaces'), hint: t('emptySpaces'), action: h(Button, { variant: 'primary', icon: 'plus', onClick: () => setCreateOpen(true) }, t('newSpace')) })
              : h(
                  'div',
                  { className: 'ks-card-grid' },
                  state.spaces.map(space => h(SpaceCard, { key: space.id, space, t, onOpen: () => openSpace(space.id), notify })),
                ),
        createOpen ? h(CreateSpaceModal, { t, onClose: () => setCreateOpen(false), onCreated: space => { setCreateOpen(false); notify(t('saved')); openSpace(space.id) } }) : null,
        h(Toast, { toast }),
      )
    }

    function SpaceCard({ space, t, onOpen, notify }) {
      const status = taskStatus(space.task, t)
      return h(
        'article',
        { className: 'ks-card', onClick: onOpen, tabIndex: 0, role: 'button', onKeyDown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onOpen() } } },
        h('div', { className: 'ks-card-top' }, h('div', { className: 'ks-card-icon' }, h(Icon, { name: 'book', size: 20 })), h('div', { className: 'ks-grow' }, h('h2', { className: 'ks-card-title' }, space.name), space.description ? h('p', { className: 'ks-card-desc' }, space.description) : null)),
        h('div', { className: 'ks-card-stats' },
          h('span', null, `${space.fileCount} 份资料`),
          h('span', null, `${space.wikiPageCount} 个 Wiki 页面`),
          h('span', null, `${space.sessionCount} 个会话`),
        ),
        h('div', { className: 'ks-card-foot' }, h(Chip, { tone: status.tone }, status.label), h('span', { className: 'ks-muted' }, `${t('lastUsed')} ${formatDate(space.lastOpenedAt || space.updatedAt)}`)),
        h(Icon, { name: 'chevron', size: 16 }),
      )
    }

    function taskStatus(task, t) {
      if (!task) return { label: t('notProcessed'), tone: 'neutral' }
      if (task.status === 'running' || task.status === 'queued') return { label: `${t('processing')} · ${task.stage || ''}`, tone: 'info' }
      if (task.status === 'done') return { label: t('ready'), tone: 'success' }
      if (task.status === 'failed') return { label: t('failed'), tone: 'danger' }
      if (task.status === 'interrupted') return { label: t('interrupted'), tone: 'warn' }
      return { label: t('notProcessed'), tone: 'neutral' }
    }

    function CreateSpaceModal({ t, onClose, onCreated }) {
      const [name, setName] = useState('')
      const [description, setDescription] = useState('')
      const [saving, setSaving] = useState(false)
      const [error, setError] = useState('')
      const submit = async () => {
        if (!name.trim()) { setError(t('spaceName')); return }
        setSaving(true)
        try {
          const data = await request('POST', '/spaces', { name, description })
          onCreated(data.space)
        } catch (submitError) {
          setError(submitError.message)
        } finally {
          setSaving(false)
        }
      }
      return h(
        Modal,
        { title: t('newSpace'), onClose, footer: [h(Button, { key: 'cancel', onClick: onClose }, t('cancel')), h(Button, { key: 'ok', variant: 'primary', onClick: submit, disabled: saving }, saving ? t('saving') : t('create'))] },
        h(Field, { label: t('spaceName') }, h('input', { className: 'ks-input', value: name, maxLength: 80, autoFocus: true, onChange: event => setName(event.target.value), placeholder: '例如：并购项目尽调' })),
        h(Field, { label: t('description'), hint: t('optional') }, h('textarea', { className: 'ks-textarea', rows: 3, value: description, onChange: event => setDescription(event.target.value), placeholder: t('spaceDesc') })),
        error ? h('p', { className: 'ks-error' }, error) : null,
      )
    }

    // ------------------------------------------------------------ space view
    function SpaceView({ id, onBack, notify }) {
      const t = useT()
      const [detail, setDetail] = useState(null)
      const [tab, setTab] = useState(() => readPref(tabKeyOf(id), 'files'))
      const [error, setError] = useState('')
      const [editOpen, setEditOpen] = useState(false)
      const [deleteOpen, setDeleteOpen] = useState(false)
      const [reprocessOpen, setReprocessOpen] = useState(false)
      const [autoContinue, setAutoContinue] = useState(false)
      const lastVerifiedRef = useRef(null)
      const handledTaskRef = useRef(null)
      const pageRef = useRef(null)

      useEffect(() => { if (pageRef.current) pageRef.current.scrollTop = 0 }, [tab])

      const load = useCallback(async () => {
        try {
          const data = await request('GET', `/spaces/${id}`)
          setDetail(data)
          return data
        } catch (loadError) {
          setError(loadError.message)
        }
      }, [id])

      useEffect(() => { void load() }, [load])

      const task = detail?.task
      const activeTask = task && (task.status === 'running' || task.status === 'queued')
      const fileBusy = Boolean(detail?.files?.some(file => file.status === 'pending' || file.status === 'parsing'))
      useEffect(() => {
        if (!activeTask && !fileBusy) return undefined
        const timer = setInterval(() => { void load() }, 2500)
        return () => clearInterval(timer)
      }, [activeTask, fileBusy, load])

      const startProcessing = async (mode = 'incremental') => {
        try {
          await request('POST', `/spaces/${id}/process`, { mode })
          notify(mode === 'full' ? '已开始全量重建' : '已开始加工')
          void load()
        } catch (startError) {
          notify(startError.message, 'error')
        }
      }

      // 核验进度：让用户看到「已核验多少 / 还要几轮」，而不是只看到一条日志。
      const knowledge = detail?.knowledge ?? {}
      const verifiedTotal = (knowledge.verifiedCount ?? 0) + (knowledge.partialCount ?? 0)
      const pendingTotal = knowledge.pendingCount ?? 0
      const perRun = detail?.limits?.maxAnalyzeFacts || 60
      const runsLeft = pendingTotal > 0 ? Math.ceil(pendingTotal / perRun) : 0

      const toggleAutoContinue = () => {
        if (!autoContinue) {
          lastVerifiedRef.current = null
          handledTaskRef.current = null
        }
        setAutoContinue(!autoContinue)
      }

      useEffect(() => {
        if (!autoContinue || !detail || activeTask) return undefined
        if (!task || task.status !== 'done') return undefined
        // 每个任务只处理一次，避免重渲染把同一个结果重复当成「一轮结束」。
        if (handledTaskRef.current === task.id) return undefined
        handledTaskRef.current = task.id
        if (pendingTotal <= 0) {
          setAutoContinue(false)
          notify(t('autoLoopDone'), 'success')
          return undefined
        }
        // 上一轮一条都没多核验，说明卡住了（例如证据确实不支持），停下来别再烧额度。
        if (lastVerifiedRef.current !== null && lastVerifiedRef.current === verifiedTotal) {
          setAutoContinue(false)
          notify(t('autoLoopStop'), 'warn')
          return undefined
        }
        lastVerifiedRef.current = verifiedTotal
        void startProcessing('incremental')
        return undefined
      }, [autoContinue, detail, activeTask, task, pendingTotal, verifiedTotal, notify, t])

      if (!detail) {
        return h(
          'div',
          { className: 'ks-page' },
          h('div', { className: 'ks-crumb' }, h(Button, { variant: 'ghost', size: 'sm', icon: 'back', onClick: onBack }, t('back'))),
          error
            ? h('div', { className: 'ks-banner ks-banner-warn' }, h(Icon, { name: 'alert', size: 16 }), h('span', null, error))
            : h('div', { className: 'ks-loading' }, h(Spinner, { size: 18 }), ' 正在加载…'),
        )
      }

      const space = detail.space
      const counts = {
        files: detail.files.length,
        parsed: detail.files.filter(file => file.status === 'parsed').length,
        pages: detail.wiki.pages.length,
        sessions: detail.sessions.length,
        results: detail.results.length,
      }
      const status = taskStatus(task, t)

      const tabButton = (key, label, count) =>
        h('button', {
          key,
          type: 'button',
          role: 'tab',
          'aria-selected': tab === key,
          'aria-controls': 'ks-tabpanel',
          id: `ks-tab-${key}`,
          className: classNames('ks-tab', tab === key && 'ks-tab-active'),
          onClick: () => {
            setTab(key)
            writePref(tabKeyOf(id), key)
          },
        }, label, count !== undefined ? h('span', { className: 'ks-tab-count' }, count) : null)

      return h(
        'div',
        { ref: pageRef, className: classNames('ks-page', tab === 'research' && 'ks-page-research') },
        h('div', { className: 'ks-crumb' }, h(Button, { variant: 'ghost', size: 'sm', icon: 'back', onClick: onBack }, t('back'))),
        h(
          'header',
          { className: 'ks-space-head' },
          h('div', { className: 'ks-grow' },
            h('div', { className: 'ks-space-title-row' }, h('h1', { className: 'ks-title' }, space.name), h(Chip, { tone: status.tone }, status.label)),
            space.description ? h('p', { className: 'ks-subtitle' }, space.description) : null,
            h('div', { className: 'ks-meta-row' },
              h('span', null, h(Icon, { name: 'file', size: 14 }), ` ${counts.parsed}/${counts.files} 份已解析`),
              h('span', null, h(Icon, { name: 'book', size: 14 }), ` ${counts.pages} 个 Wiki 页面`),
              h('span', null, h(Icon, { name: 'chat', size: 14 }), ` ${counts.sessions} 个研究会话`),
              detail.model ? h('span', null, h(Icon, { name: 'spark', size: 14 }), ` ${detail.model.label}`) : null,
            ),
          ),
          h('div', { className: 'ks-head-actions' },
            h(Button, { icon: 'edit', onClick: () => setEditOpen(true) }, t('rename')),
            h(Button, { icon: 'trash', danger: true, onClick: () => setDeleteOpen(true) }, t('delete')),
            activeTask
              ? h(Button, {
                  variant: 'secondary',
                  icon: 'close',
                  onClick: async () => {
                    const result = await request('POST', `/spaces/${id}/cancel`).catch(cancelError => ({ error: cancelError.message }))
                    if (result.error) notify(result.error, 'error')
                    else notify(result.cancelled ? t('cancelDone') : '当前没有正在运行的任务')
                    void load()
                  },
                }, t('cancelProcess'))
              : h(React.Fragment, null,
                  h(Button, { variant: 'primary', icon: 'spark', onClick: () => startProcessing('incremental'), disabled: counts.files === 0 }, task && task.status !== 'done' ? t('continueProcess') : t('process')),
                  h(Button, { icon: 'refresh', onClick: () => setReprocessOpen(true), disabled: counts.files === 0 }, t('reprocess')),
                ),
          ),
        ),
        activeTask || (task && task.status !== 'done') || pendingTotal > 0
          ? h(TaskPanel, {
              task,
              t,
              active: activeTask,
              progress: { verified: verifiedTotal, total: knowledge.factCount ?? 0, pending: pendingTotal, runsLeft },
              autoContinue,
              onToggleAuto: toggleAutoContinue,
            })
          : null,
        detail.model && !detail.model.available ? h('div', { className: 'ks-banner ks-banner-warn' }, h(Icon, { name: 'alert', size: 16 }), h('span', null, t('modelMissing'))) : null,
        h('div', { className: 'ks-tabs', role: 'tablist' },
          tabButton('files', t('files'), counts.files),
          tabButton('wiki', t('wiki'), counts.pages),
          tabButton('research', t('research'), counts.sessions),
          tabButton('results', t('results'), counts.results),
        ),
        h('div', { className: 'ks-tabpanel', role: 'tabpanel', id: 'ks-tabpanel', 'aria-labelledby': `ks-tab-${tab}` },
          tab === 'files'
            ? h(FilesTab, { spaceId: id, detail, t, notify, reload: load, startProcessing, activeTask })
            : tab === 'wiki'
              ? h(WikiTab, { spaceId: id, detail, t, notify, reload: load, startProcessing, activeTask })
              : tab === 'research'
                ? h(ResearchTab, { spaceId: id, detail, t, notify, reload: load })
                : h(ResultsTab, { spaceId: id, detail, t, notify, reload: load }),
        ),
        editOpen ? h(EditSpaceModal, { space, t, onClose: () => setEditOpen(false), onSaved: async () => { setEditOpen(false); notify(t('saved')); await load() } }) : null,
        deleteOpen ? h(ConfirmModal, {
          title: t('delete'),
          message: t('confirmDeleteSpace'),
          danger: true,
          confirmLabel: t('delete'),
          onClose: () => setDeleteOpen(false),
          onConfirm: async () => { try { await request('DELETE', `/spaces/${id}`); onBack() } catch (deleteError) { notify(deleteError.message, 'error') } },
        }) : null,
        reprocessOpen ? h(ConfirmModal, {
          title: t('reprocess'),
          message: t('confirmReprocess'),
          confirmLabel: t('reprocess'),
          onClose: () => setReprocessOpen(false),
          onConfirm: async () => { setReprocessOpen(false); await startProcessing('full') },
        }) : null,
      )
    }

    function TaskPanel({ task, t, active, progress, autoContinue, onToggleAuto }) {
      const status = taskStatus(task, t)
      const busy = task && (task.status === 'running' || task.status === 'queued')
      const summary = progress && progress.total > 0
        ? `${t('verified')} ${progress.verified}/${progress.total} · ${t('pendingFacts')} ${progress.pending}${progress.runsLeft > 0 ? ` · ${t('runsLeft')} ${progress.runsLeft} ${t('runsUnit')}` : ''}`
        : ''
      return h(
        'div', { className: 'ks-task' },
        h('div', { className: 'ks-task-head' }, h('span', { className: 'ks-task-label' }, status.label), h('span', { className: 'ks-muted' }, task.message || '')),
        active && task.status === 'running' ? h(ProgressBar, { value: task.progress }) : null,
        summary || progress?.pending > 0
          ? h('div', { className: 'ks-task-progress' },
              h('span', null, summary),
              !busy && onToggleAuto
                ? h(Button, { size: 'sm', variant: autoContinue ? 'secondary' : 'ghost', icon: 'spark', onClick: onToggleAuto }, autoContinue ? t('autoLoopOff') : t('autoContinue'))
                : null,
            )
          : null,
        task.error ? h('p', { className: 'ks-error' }, task.error) : null,
        task.log && task.log.length > 0 ? h('details', { className: 'ks-log' }, h('summary', null, `${t('log')}（${task.log.length}）`), h('pre', null, task.log.slice(-12).join('\n'))) : null,
      )
    }

    function EditSpaceModal({ space, t, onClose, onSaved }) {
      const [name, setName] = useState(space.name)
      const [description, setDescription] = useState(space.description || '')
      const [saving, setSaving] = useState(false)
      const [error, setError] = useState('')
      const save = async () => {
        setSaving(true)
        try {
          await request('PATCH', `/spaces/${space.id}`, { name, description })
          onSaved()
        } catch (saveError) {
          setError(saveError.message)
          setSaving(false)
        }
      }
      return h(
        Modal,
        { title: t('renameSpace'), onClose, footer: [h(Button, { key: 'cancel', onClick: onClose }, t('cancel')), h(Button, { key: 'ok', variant: 'primary', onClick: save, disabled: saving }, saving ? t('saving') : t('save'))] },
        h(Field, { label: t('spaceName') }, h('input', { className: 'ks-input', value: name, maxLength: 80, onChange: event => setName(event.target.value) })),
        h(Field, { label: t('description') }, h('textarea', { className: 'ks-textarea', rows: 3, value: description, onChange: event => setDescription(event.target.value) })),
        error ? h('p', { className: 'ks-error' }, error) : null,
      )
    }

    // ---------------------------------------------------------------- files
    function FilesTab({ spaceId, detail, t, notify, reload, startProcessing, activeTask }) {
      const inputRef = useRef(null)
      const [uploads, setUploads] = useState([])
      const [dragging, setDragging] = useState(false)
      const [preview, setPreview] = useState(null)
      const [confirmFile, setConfirmFile] = useState(null)
      const [reparsing, setReparsing] = useState(null)
      const limit = detail.limits?.maxFileBytes || 50 * 1024 * 1024

      const doUpload = async fileList => {
        const files = [...fileList]
        if (files.length === 0) return
        const entries = files.map(file => ({ id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, name: file.name, status: 'waiting', error: '' }))
        setUploads(previous => [...previous, ...entries])
        let succeeded = 0
        let failed = 0
        let queued = false
        for (const [index, file] of files.entries()) {
          const entry = entries[index]
          const setEntry = patch => setUploads(previous => previous.map(item => (item.id === entry.id ? { ...item, ...patch } : item)))
          if (file.size > limit) {
            failed += 1
            setEntry({ status: 'error', error: t('fileTooLarge') })
            continue
          }
          setEntry({ status: 'uploading' })
          try {
            const response = await uploadOne(spaceId, file)
            succeeded += 1
            if (response.queued) queued = true
            setEntry({ status: 'done' })
          } catch (uploadError) {
            failed += 1
            setEntry({ status: 'error', error: uploadError.message })
          }
        }
        if (failed > 0) notify(`${t('uploadDone')} ${succeeded}/${files.length}，${failed} 个失败`, 'error')
        else if (queued) notify(t('uploadQueued'))
        else notify(`${t('uploadDone')} · ${succeeded}/${files.length}`)
        await reload()
      }

      return h(
        'div',
        { className: 'ks-tab-body' },
        h(
          'div',
          {
            className: classNames('ks-dropzone', dragging && 'ks-dropzone-active'),
            onDragOver: event => { event.preventDefault(); setDragging(true) },
            onDragLeave: () => setDragging(false),
            onDrop: event => { event.preventDefault(); setDragging(false); void doUpload(event.dataTransfer.files) },
          },
          h('div', { className: 'ks-dropzone-icon' }, h(Icon, { name: 'upload', size: 24 })),
          h('p', { className: 'ks-dropzone-title' }, t('dropHint')),
          h('p', { className: 'ks-muted' }, t('supported')),
          h('div', { className: 'ks-dropzone-actions' },
            h(Button, { variant: 'primary', icon: 'upload', onClick: () => inputRef.current?.click() }, t('upload')),
            h('input', { ref: inputRef, type: 'file', multiple: true, hidden: true, accept: '.pdf,.docx,.xlsx,.pptx,.txt,.md,.markdown', onChange: event => { void doUpload(event.target.files); event.target.value = '' } }),
          ),
        ),
        uploads.length > 0 ? h('div', { className: 'ks-upload-list' }, uploads.map(item => h('div', { key: item.id, className: 'ks-upload-row' }, h(Icon, { name: item.status === 'done' ? 'check' : item.status === 'error' ? 'alert' : 'file', size: 14 }), h('span', { className: 'ks-grow ks-ellipsis' }, item.name), h('span', { className: classNames('ks-muted', item.status === 'error' && 'ks-text-danger') }, item.status === 'done' ? t('uploaded') : item.status === 'error' ? item.error : item.status === 'uploading' ? t('uploading') : '等待')))) : null,
        detail.files.length === 0
          ? h(EmptyState, { icon: 'file', title: t('emptyFiles') })
          : h('div', { className: 'ks-file-list' },
              detail.files.map(file => h(FileRow, {
                key: file.id,
                file,
                spaceId,
                t,
                busy: reparsing === file.id,
                onPreview: () => setPreview(file),
                onDelete: () => setConfirmFile(file),
                onReparse: async () => {
                  setReparsing(file.id)
                  try {
                    await request('POST', `/spaces/${spaceId}/files/${file.id}/reparse`)
                    notify('重新解析完成')
                    await reload()
                  } catch (reparseError) {
                    notify(reparseError.message, 'error')
                  } finally {
                    setReparsing(null)
                  }
                },
              })),
            ),
        preview ? h(FilePreviewModal, { spaceId, file: preview, t, onClose: () => setPreview(null) }) : null,
        confirmFile ? h(ConfirmModal, {
          title: t('delete'),
          message: `${fileLabel(confirmFile)} — ${t('confirmDeleteFile')}`,
          danger: true,
          confirmLabel: t('delete'),
          onClose: () => setConfirmFile(null),
          onConfirm: async () => {
            try { await request('DELETE', `/spaces/${spaceId}/files/${confirmFile.id}`); setConfirmFile(null); notify(t('saved')); await reload() } catch (deleteError) { notify(deleteError.message, 'error') }
          },
        }) : null,
      )
    }

    function fileLabel(file) {
      return file?.name || '文件'
    }

    function FileRow({ file, spaceId, t, busy, onPreview, onDelete, onReparse }) {
      const status = file.status === 'parsed' ? { label: t('parsed'), tone: 'success' } : file.status === 'parsing' ? { label: t('parsing'), tone: 'info' } : file.status === 'failed' ? { label: t('parseFailed'), tone: 'danger' } : { label: t('pending'), tone: 'neutral' }
      return h(
        'div', { className: 'ks-file-row' },
        h('div', { className: 'ks-file-icon' }, h(Icon, { name: file.ext === 'pdf' ? 'doc' : 'file', size: 18 })),
        h('div', { className: 'ks-grow' },
          h('div', { className: 'ks-file-name' }, file.name),
          h('div', { className: 'ks-file-meta' }, `${(file.ext || '').toUpperCase()} · ${formatSize(file.size)}`, file.status === 'parsed' ? ` · ${file.locatorCount || 0} 个出处 · ${file.chars || 0} 字` : '', file.error ? ` · ${file.error}` : ''),
        ),
        h(Chip, { tone: status.tone }, status.label),
        h('div', { className: 'ks-row-actions' },
          h(IconButton, { icon: 'eye', label: t('preview'), onClick: onPreview, disabled: file.status !== 'parsed' }),
          h(IconButton, { icon: 'download', label: t('download'), onClick: () => { window.open(`${API}/spaces/${spaceId}/files/${file.id}`, '_blank') } }),
          h(IconButton, { icon: 'refresh', label: t('reparse'), onClick: onReparse, disabled: busy }),
          h(IconButton, { icon: 'trash', label: t('delete'), danger: true, onClick: onDelete }),
        ),
      )
    }

    function FilePreviewModal({ spaceId, file, t, onClose, focusLabel }) {
      const [meta, setMeta] = useState(null)
      const [locators, setLocators] = useState([])
      const [error, setError] = useState('')
      const [offset, setOffset] = useState(0)
      const focusRef = useRef(null)
      const limit = 25
      const load = useCallback(async (nextOffset = 0) => {
        try {
          // 首屏带 label 时由服务端定位到该段并回传 offset，后续翻页按 offset 走。
          const query = nextOffset === 0 && focusLabel
            ? `label=${encodeURIComponent(focusLabel)}&limit=${limit}`
            : `offset=${nextOffset}&limit=${limit}`
          const data = await request('GET', `/spaces/${spaceId}/files/${file.id}/preview?${query}`)
          setMeta(data)
          setLocators(previous => (nextOffset === 0 ? data.locators : [...previous, ...data.locators]))
          setOffset(typeof data.offset === 'number' ? data.offset : nextOffset)
        } catch (loadError) {
          setError(loadError.message)
        }
      }, [file.id, spaceId, focusLabel])
      useEffect(() => { void load(0) }, [load])
      useEffect(() => {
        if (focusRef.current && typeof focusRef.current.scrollIntoView === 'function') {
          focusRef.current.scrollIntoView({ block: 'center' })
        }
      }, [locators])
      return h(
        Modal,
        {
          title: `${t('previewTitle')} · ${file.name}`,
          onClose,
          wide: true,
          footer: [h(Button, { key: 'close', onClick: onClose }, t('close'))],
        },
        error ? h('p', { className: 'ks-error' }, error) : null,
        meta
          ? h(React.Fragment, null,
              h('p', { className: 'ks-muted' }, `${(file.ext || '').toUpperCase()} · ${formatSize(file.size)} · ${meta.parser || ''} · ${meta.total} 个出处`),
              meta.warnings && meta.warnings.length > 0 ? h('div', { className: 'ks-banner ks-banner-warn' }, h(Icon, { name: 'alert', size: 15 }), h('span', null, meta.warnings.join('；'))) : null,
              h('div', { className: 'ks-locator-list' },
                locators.map((locator, index) => h('div', {
                  key: index,
                  ref: focusLabel && locator.label === focusLabel ? focusRef : undefined,
                  className: classNames('ks-locator', focusLabel && locator.label === focusLabel && 'ks-locator-focus'),
                },
                  h('div', { className: 'ks-locator-label' }, locator.label || `片段 ${index + 1}`),
                  h('pre', { className: 'ks-locator-text' }, locator.text),
                )),
              ),
              offset + locators.length < meta.total ? h(Button, { onClick: () => { void load(offset + limit) } }, t('showMore')) : null,
            )
          : h('div', { className: 'ks-loading' }, h(Spinner, { size: 16 })),
      )
    }

    // ----------------------------------------------------------------- wiki
    function WikiTab({ spaceId, detail, t, notify, reload, startProcessing, activeTask }) {
      const pages = detail.wiki.pages || []
      const [slug, setSlug] = useState(() => readPref(wikiKeyOf(spaceId), 'index'))
      const [page, setPage] = useState(null)
      const [editing, setEditing] = useState(false)
      const [draft, setDraft] = useState('')
      const [error, setError] = useState('')

      const loadPage = useCallback(async nextSlug => {
        if (nextSlug === 'index') { setPage(null); setError(''); return }
        try {
          const data = await request('GET', `/spaces/${spaceId}/wiki/pages/${encodeURIComponent(nextSlug)}`)
          setPage(data.page)
          setDraft(data.page.markdown)
          setError('')
        } catch (loadError) {
          setError(loadError.message)
        }
      }, [spaceId])

      useEffect(() => { if (slug !== 'index' && !editing) void loadPage(slug) }, [slug, detail.wiki.updatedAt, loadPage, editing])
      useEffect(() => { if (slug !== 'index' && !pages.some(item => item.slug === slug)) setSlug('index') }, [pages, slug])
      useEffect(() => { writePref(wikiKeyOf(spaceId), slug) }, [spaceId, slug])

      const switchPage = useCallback(next => {
        if (editing && page && draft !== page.markdown && !window.confirm(t('discardDraft'))) return
        setEditing(false)
        setSlug(next)
      }, [editing, page, draft, t])

      const savePage = async () => {
        try {
          await request('PUT', `/spaces/${spaceId}/wiki/pages/${encodeURIComponent(slug)}`, { markdown: draft })
          setEditing(false)
          notify(t('saved'))
          await loadPage(slug)
          await reload()
        } catch (saveError) {
          notify(saveError.message, 'error')
        }
      }

      const knowledge = detail.knowledge
      const indexMarkdown = detail.wiki.indexMarkdown || ''
      const openWikiLink = useCallback(href => {
        const clean = String(href).split('#')[0].split('?')[0].replace(/^\.?\//, '').replace(/^pages\//, '').replace(/\.md$/i, '')
        switchPage(clean === 'index' || clean === '' ? 'index' : clean)
      }, [switchPage])

      return h(
        'div',
        { className: 'ks-tab-body ks-wiki' },
        h('div', { className: 'ks-wiki-stats' },
          h(Chip, { tone: 'neutral' }, `${t('facts')} ${knowledge.factCount}`),
          h(Chip, { tone: 'success' }, `${t('verified')} ${knowledge.verifiedCount}`),
          h(Chip, { tone: 'neutral' }, `${t('entities')} ${knowledge.entityCount}`),
          h(Chip, { tone: 'warn' }, `${t('conflicts')} ${knowledge.conflictCount}`),
          h(Chip, { tone: 'warn' }, `${t('questions')} ${knowledge.questionCount}`),
          h(Chip, { tone: 'neutral' }, `${t('versions')} ${(detail.wiki.history || []).length}`),
          h('span', { className: 'ks-grow' }),
          h(Button, { icon: 'refresh', onClick: () => startProcessing('incremental'), disabled: activeTask || detail.files.length === 0 }, t('continueProcess')),
        ),
        pages.length === 0 && !indexMarkdown
          ? h(EmptyState, { icon: 'book', title: t('emptyWiki'), action: h(Button, { variant: 'primary', icon: 'spark', disabled: detail.files.length === 0 || activeTask, onClick: () => startProcessing('incremental') }, t('process')) })
          : h('div', { className: 'ks-wiki-grid' },
              h('aside', { className: 'ks-wiki-nav' },
                h('button', { type: 'button', className: classNames('ks-wiki-link', slug === 'index' && 'ks-wiki-link-active'), onClick: () => switchPage('index') }, h(Icon, { name: 'book', size: 14 }), t('index')),
                pages.map(item => h('button', {
                  key: item.slug,
                  type: 'button',
                  className: classNames('ks-wiki-link', slug === item.slug && 'ks-wiki-link-active'),
                  onClick: () => switchPage(item.slug),
                }, h('span', { className: 'ks-grow ks-ellipsis' }, item.title), item.summary ? h('span', { className: 'ks-wiki-dot', title: item.summary }) : null)),
              ),
              h('section', { className: 'ks-wiki-content' },
                h('div', { className: 'ks-wiki-toolbar' },
                  h('span', { className: 'ks-muted' }, detail.wiki.updatedAt ? `${t('updatedAt')} ${formatDate(detail.wiki.updatedAt)}` : ''),
                  h('span', { className: 'ks-grow' }),
                  slug !== 'index' ? (editing ? h(React.Fragment, null,
                    h(Button, { onClick: () => { setEditing(false); setDraft(page?.markdown || '') } }, t('cancel')),
                    h(Button, { variant: 'primary', icon: 'check', onClick: savePage }, t('save')),
                  ) : h(Button, { icon: 'edit', onClick: () => setEditing(true) }, t('edit'))) : null,
                ),
                error ? h('p', { className: 'ks-error' }, error) : null,
                editing
                  ? h('textarea', { className: 'ks-textarea ks-wiki-editor', value: draft, onChange: event => setDraft(event.target.value) })
                  : slug === 'index'
                    ? (indexMarkdown ? h(Markdown, { text: indexMarkdown, onWikiLink: openWikiLink }) : h(EmptyState, { icon: 'book', title: t('emptyWiki') }))
                    : page
                      ? h(React.Fragment, null,
                          page.summary ? h('p', { className: 'ks-page-summary' }, page.summary) : null,
                          h(Markdown, { text: editing ? draft : page.markdown, onWikiLink: openWikiLink }),
                          page.related && page.related.length > 0 ? h('div', { className: 'ks-related' }, `${t('related')}：`, page.related.map(related => h('button', { key: related, type: 'button', className: 'ks-link-btn', onClick: () => switchPage(related) }, related))) : null,
                          page.sources && page.sources.length > 0 ? h('div', { className: 'ks-related' }, `${t('sourceCount')}：`, page.sources.map((source, index) => h('span', { key: index, className: 'ks-muted' }, `${source.fileName}${source.locatorLabel ? ` · ${source.locatorLabel}` : ''}`))) : null,
                        )
                      : h('div', { className: 'ks-loading' }, h(Spinner, { size: 16 })),
              ),
            ),
      )
    }

    // -------------------------------------------------------------- research
    function ResearchTab({ spaceId, detail, t, notify, reload }) {
      const [sessionId, setSessionId] = useState(() => {
        const stored = readPref(sessionKeyOf(spaceId), null)
        return stored && detail.sessions.some(item => item.id === stored) ? stored : detail.sessions[0]?.id || null
      })
      const [session, setSession] = useState(null)
      const [draft, setDraft] = useState('')
      // 每个会话各自记录「正在等回答」，避免一个会话在跑就把整个面板锁死。
      const [pendingIds, setPendingIds] = useState(() => new Set())
      const [loadingSession, setLoadingSession] = useState(false)
      const [renameOpen, setRenameOpen] = useState(false)
      const [deleteOpen, setDeleteOpen] = useState(false)
      const [saveResult, setSaveResult] = useState(null)
      const [sourcePreview, setSourcePreview] = useState(null)
      const [readSize, setReadSize] = useState(loadReadSize)
      const messagesRef = useRef(null)
      const sessionIdRef = useRef(sessionId)
      const pendingRef = useRef(new Set())
      const scrollRestoredRef = useRef(false)
      const lastCountRef = useRef(0)
      const lastScrollSaveRef = useRef(0)

      useEffect(() => { sessionIdRef.current = sessionId }, [sessionId])
      useEffect(() => { writePref(sessionKeyOf(spaceId), sessionId) }, [spaceId, sessionId])
      // 切回某个会话时把草稿恢复回来。
      useEffect(() => {
        if (!sessionId) return
        setDraft(readPref(draftKeyOf(spaceId, sessionId), ''))
      }, [spaceId, sessionId])
      useEffect(() => {
        if (!sessionId) return undefined
        const timer = setTimeout(() => writePref(draftKeyOf(spaceId, sessionId), draft), 350)
        return () => clearTimeout(timer)
      }, [spaceId, sessionId, draft])
      useEffect(() => { storeReadSize(readSize) }, [readSize])

      const sending = pendingIds.has(sessionId)

      const shiftReadSize = delta => {
        const current = READ_SIZES.indexOf(readSize)
        const from = current === -1 ? READ_SIZES.indexOf(DEFAULT_READ_SIZE) : current
        const next = Math.max(0, Math.min(READ_SIZES.length - 1, from + delta))
        setReadSize(READ_SIZES[next])
      }

      const loadSession = useCallback(async id => {
        if (!id) { setSession(null); return }
        setLoadingSession(true)
        try {
          const data = await request('GET', `/spaces/${spaceId}/sessions/${id}`)
          // 拉取期间用户可能已经切走，别把旧会话塞回视图。
          if (sessionIdRef.current === id) setSession(data.session)
        } catch (error) {
          notify(error.message, 'error')
        } finally {
          setLoadingSession(false)
        }
      }, [notify, spaceId])

      useEffect(() => { void loadSession(sessionId) }, [sessionId, loadSession])
      useEffect(() => { if (!sessionId && detail.sessions.length > 0) setSessionId(detail.sessions[0].id) }, [detail.sessions, sessionId])

      useEffect(() => {
        scrollRestoredRef.current = false
        lastCountRef.current = 0
      }, [sessionId])

      // 回到上次的滚动位置；只有真的来了新消息才跳到底部。
      useEffect(() => {
        const node = messagesRef.current
        if (!node) return
        const count = session?.messages?.length ?? 0
        if (!scrollRestoredRef.current) {
          if (count === 0) return
          const saved = readPref(scrollKeyOf(spaceId, sessionId), null)
          node.scrollTop = typeof saved === 'number' ? saved : node.scrollHeight
          scrollRestoredRef.current = true
          lastCountRef.current = count
          return
        }
        if (count > lastCountRef.current || sending) node.scrollTop = node.scrollHeight
        lastCountRef.current = count
      }, [session?.messages?.length, sending, sessionId, spaceId])

      const saveScroll = event => {
        const now = Date.now()
        if (now - lastScrollSaveRef.current < 600) return
        lastScrollSaveRef.current = now
        writePref(scrollKeyOf(spaceId, sessionId), Math.round(event.currentTarget.scrollTop))
      }

      const changeSession = nextId => {
        if (sessionId) writePref(draftKeyOf(spaceId, sessionId), draft)
        setSessionId(nextId)
      }

      const createSession = async () => {
        try {
          const data = await request('POST', `/spaces/${spaceId}/sessions`, {})
          changeSession(data.session.id)
          setSession(data.session)
          await reload()
        } catch (error) {
          notify(error.message, 'error')
        }
      }

      const markPending = (id, pending) => {
        // 同步更新 ref，防止连点两次在重渲染前重复提交。
        if (pending) pendingRef.current.add(id)
        else pendingRef.current.delete(id)
        setPendingIds(previous => {
          const next = new Set(previous)
          if (pending) next.add(id)
          else next.delete(id)
          return next
        })
      }

      const send = async () => {
        const content = draft.trim()
        if (!content) return
        let id = sessionId
        if (id && pendingRef.current.has(id)) return
        if (!id) {
          try {
            const data = await request('POST', `/spaces/${spaceId}/sessions`, {})
            id = data.session.id
            changeSession(id)
            setSession(data.session)
            await reload()
          } catch (error) {
            notify(error.message, 'error')
            return
          }
        }
        markPending(id, true)
        setDraft('')
        const optimistic = { id: `local-${Date.now()}`, role: 'user', content, createdAt: new Date().toISOString() }
        setSession(previous => (previous && previous.id === id ? { ...previous, messages: [...(previous.messages || []), optimistic] } : previous))
        try {
          const data = await request('POST', `/spaces/${spaceId}/sessions/${id}/messages`, { content })
          // 回答回来时用户可能已在别的会话，只更新它自己所属的那个。
          if (sessionIdRef.current === id) setSession(data.session)
          await reload()
        } catch (error) {
          notify(error.message, 'error')
          if (sessionIdRef.current === id) {
            setDraft(previous => previous || content)
            await loadSession(id)
          }
        } finally {
          markPending(id, false)
        }
      }

      const messages = session?.messages || []

      return h(
        'div',
        { className: 'ks-tab-body ks-research', style: { '--ks-read-size': `${readSize}px` } },
        h('aside', { className: 'ks-session-nav' },
          h('div', { className: 'ks-session-nav-head' },
            h('span', { className: 'ks-section-title' }, t('research')),
            h(IconButton, { icon: 'plus', label: t('newSession'), onClick: createSession }),
          ),
          detail.sessions.length === 0
            ? h('p', { className: 'ks-muted ks-pad' }, t('emptySessions'))
            : detail.sessions.map(item => h('button', {
                key: item.id,
                type: 'button',
                className: classNames('ks-session-link', item.id === sessionId && 'ks-session-link-active'),
                onClick: () => changeSession(item.id),
              }, h('span', { className: 'ks-grow ks-ellipsis' }, item.title), h('span', { className: 'ks-muted' }, `${item.messageCount || 0}${pendingIds.has(item.id) ? ' · 运行中' : ''}`))),
        ),
        h('section', { className: 'ks-chat' },
          session
            ? h(React.Fragment, null,
                h('div', { className: 'ks-chat-head' },
                  h('div', { className: 'ks-grow' }, h('div', { className: 'ks-chat-title' }, session.title), h('div', { className: 'ks-muted' }, session.updatedAt ? `${t('updatedAt')} ${formatDate(session.updatedAt)}` : '')),
                  h('div', { className: 'ks-font-ctrl', role: 'group', 'aria-label': t('fontSize'), title: t('fontSize') },
                    h('button', {
                      type: 'button',
                      className: 'ks-font-btn',
                      title: t('fontSmaller'),
                      'aria-label': t('fontSmaller'),
                      onClick: () => shiftReadSize(-1),
                      disabled: readSize === READ_SIZES[0],
                    }, 'A−'),
                    h('span', { className: 'ks-font-value', 'aria-hidden': true }, `${readSize}px`),
                    h('button', {
                      type: 'button',
                      className: 'ks-font-btn',
                      title: t('fontLarger'),
                      'aria-label': t('fontLarger'),
                      onClick: () => shiftReadSize(1),
                      disabled: readSize === READ_SIZES[READ_SIZES.length - 1],
                    }, 'A+'),
                  ),
                  h(IconButton, { icon: 'edit', label: t('renameSession'), onClick: () => setRenameOpen(true) }),
                  h(IconButton, { icon: 'trash', label: t('delete'), danger: true, onClick: () => setDeleteOpen(true) }),
                ),
                h('div', { className: 'ks-messages', ref: messagesRef, onScroll: saveScroll },
                  messages.length === 0 ? h(EmptyState, { icon: 'chat', title: t('noMessages') }) : messages.map(message => h(MessageBubble, { key: message.id, message, t, onSave: () => setSaveResult({ title: `研究记录 · ${formatDate(message.createdAt)}`, content: message.content, sessionId }), onOpenSource: citation => {
                    const file = (detail.files || []).find(item => item.id === citation.fileId)
                    if (file) setSourcePreview({ file, label: citation.locatorLabel || '' })
                  } })),
                  sending ? h('div', { className: 'ks-thinking' }, h(Spinner, { size: 14 }), t('thinking')) : null,
                ),
                h('div', { className: 'ks-composer' },
                  h('textarea', {
                    className: 'ks-textarea ks-composer-input',
                    rows: 3,
                    value: draft,
                    placeholder: t('askPlaceholder'),
                    onChange: event => setDraft(event.target.value),
                    onKeyDown: event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send() } },
                  }),
                  h('div', { className: 'ks-composer-actions' },
                    h(Button, { variant: 'primary', icon: 'send', onClick: send, disabled: sending || !draft.trim() }, t('send')),
                  ),
                ),
              )
            : h(EmptyState, { icon: 'chat', title: t('emptySessions'), action: h(Button, { variant: 'primary', icon: 'plus', onClick: createSession }, t('newSession')) }),
        ),
        renameOpen && session ? h(RenameModal, {
          title: t('renameSession'),
          initial: session.title,
          t,
          onClose: () => setRenameOpen(false),
          onSave: async value => {
            try { await request('PATCH', `/spaces/${spaceId}/sessions/${session.id}`, { title: value }); setRenameOpen(false); await loadSession(session.id); await reload() } catch (error) { notify(error.message, 'error') }
          },
        }) : null,
        deleteOpen && session ? h(ConfirmModal, {
          title: t('delete'),
          message: t('confirmDeleteSession'),
          danger: true,
          confirmLabel: t('delete'),
          onClose: () => setDeleteOpen(false),
          onConfirm: async () => { try { await request('DELETE', `/spaces/${spaceId}/sessions/${session.id}`); setDeleteOpen(false); setSessionId(null); setSession(null); await reload() } catch (error) { notify(error.message, 'error') } },
        }) : null,
        saveResult ? h(ResultEditor, {
          spaceId,
          t,
          initial: saveResult,
          onClose: () => setSaveResult(null),
          onSaved: async () => { setSaveResult(null); notify(t('saved')); await reload() },
        }) : null,
        sourcePreview ? h(FilePreviewModal, {
          spaceId,
          file: sourcePreview.file,
          focusLabel: sourcePreview.label,
          t,
          onClose: () => setSourcePreview(null),
        }) : null,
      )
    }

    function MessageBubble({ message, t, onSave, onOpenSource }) {
      const isUser = message.role === 'user'
      const suggestions = message.recall && Array.isArray(message.recall.suggestions) ? message.recall.suggestions : []
      return h(
        'div', { className: classNames('ks-message', isUser ? 'ks-message-user' : 'ks-message-assistant') },
        h('div', { className: 'ks-message-head' }, isUser ? '你' : 'AI 研究助手', h('span', { className: 'ks-muted' }, formatDate(message.createdAt))),
        h('div', { className: 'ks-message-body' }, isUser ? h('p', { className: 'ks-pre-wrap' }, message.content) : h(Markdown, { text: message.content })),
        !isUser && message.recall && message.recall.weak
          ? h('div', { className: 'ks-recall' },
              h(Icon, { name: 'alert', size: 14 }),
              h('span', null, t('recallHint')),
              suggestions.length > 0 ? h('span', null, `${t('tryTerms')}：${suggestions.join('、')}`) : null,
            )
          : null,
        !isUser && message.citations && message.citations.length > 0
          ? h('div', { className: 'ks-citations' }, message.citations.map((citation, index) => h('button', {
              key: index,
              type: 'button',
              className: classNames('ks-citation', citation.fileId && 'ks-citation-link'),
              title: citation.fileId ? t('openSource') : '',
              disabled: !citation.fileId,
              onClick: citation.fileId && onOpenSource ? () => onOpenSource(citation) : undefined,
            }, `${citation.fileName}${citation.locatorLabel ? ` · ${citation.locatorLabel}` : ''}`)))
          : null,
        !isUser ? h('div', { className: 'ks-message-actions' }, h(Button, { size: 'sm', variant: 'ghost', icon: 'book', onClick: onSave }, t('saveAsResult'))) : null,
      )
    }

    function RenameModal({ title, initial, t, onClose, onSave }) {
      const [value, setValue] = useState(initial || '')
      return h(
        Modal,
        { title, onClose, footer: [h(Button, { key: 'cancel', onClick: onClose }, t('cancel')), h(Button, { key: 'ok', variant: 'primary', onClick: () => { if (value.trim()) void onSave(value.trim()) } }, t('save'))] },
        h(Field, { label: t('sessionTitle') }, h('input', { className: 'ks-input', value, autoFocus: true, maxLength: 120, onChange: event => setValue(event.target.value) })),
      )
    }

    // --------------------------------------------------------------- results
    function ResultsTab({ spaceId, detail, t, notify, reload }) {
      const [editing, setEditing] = useState(null)
      const [confirmDelete, setConfirmDelete] = useState(null)
      return h(
        'div',
        { className: 'ks-tab-body' },
        h('div', { className: 'ks-section-head' },
          h('div', null, h('h2', { className: 'ks-section-title' }, t('results')), h('p', { className: 'ks-muted' }, `${detail.results.length} 份成果`)),
          h(Button, { variant: 'primary', icon: 'plus', onClick: () => setEditing({ mode: 'new' }) }, '新建成果'),
        ),
        detail.results.length === 0
          ? h(EmptyState, { icon: 'book', title: t('emptyResults') })
          : h('div', { className: 'ks-result-list' },
              detail.results.map(item => h('div', { key: item.id, className: 'ks-result-row' },
                h('div', { className: 'ks-file-icon' }, h(Icon, { name: 'book', size: 18 })),
                h('div', { className: 'ks-grow' }, h('div', { className: 'ks-file-name' }, item.title), h('div', { className: 'ks-file-meta' }, `${item.kind === 'research' ? '研究记录' : '成果'} · ${t('updatedAt')} ${formatDate(item.updatedAt)}`)),
                h('div', { className: 'ks-row-actions' },
                  h(IconButton, { icon: 'eye', label: t('open'), onClick: async () => { try { const data = await request('GET', `/spaces/${spaceId}/results/${item.id}`); setEditing({ mode: 'edit', result: data.result }) } catch (error) { notify(error.message, 'error') } } }),
                  h(IconButton, { icon: 'download', label: t('exportResult'), onClick: () => window.open(`${API}/spaces/${spaceId}/results/${item.id}/export`, '_blank') }),
                  h(IconButton, { icon: 'trash', label: t('delete'), danger: true, onClick: () => setConfirmDelete(item) }),
                ),
              )),
            ),
        editing ? h(ResultEditor, {
          spaceId,
          t,
          initial: editing.mode === 'edit' ? editing.result : { title: '', content: '' },
          onClose: () => setEditing(null),
          onSaved: async () => { setEditing(null); notify(t('saved')); await reload() },
        }) : null,
        confirmDelete ? h(ConfirmModal, {
          title: t('delete'),
          message: t('confirmDeleteResult'),
          danger: true,
          confirmLabel: t('delete'),
          onClose: () => setConfirmDelete(null),
          onConfirm: async () => { try { await request('DELETE', `/spaces/${spaceId}/results/${confirmDelete.id}`); setConfirmDelete(null); notify(t('saved')); await reload() } catch (error) { notify(error.message, 'error') } },
        }) : null,
      )
    }

    function ResultEditor({ spaceId, t, initial, onClose, onSaved }) {
      const [title, setTitle] = useState(initial.title || '')
      const [content, setContent] = useState(initial.content || '')
      const [saving, setSaving] = useState(false)
      const [error, setError] = useState('')
      const isNew = !initial.id
      const save = async () => {
        if (!title.trim()) { setError(t('resultTitle')); return }
        if (!content.trim()) { setError(t('content')); return }
        setSaving(true)
        try {
          if (isNew) await request('POST', `/spaces/${spaceId}/results`, { title, content, sessionId: initial.sessionId ?? null, kind: initial.sessionId ? 'research' : 'report' })
          else await request('PATCH', `/spaces/${spaceId}/results/${initial.id}`, { title, content })
          onSaved()
        } catch (saveError) {
          setError(saveError.message)
          setSaving(false)
        }
      }
      return h(
        Modal,
        {
          title: isNew ? t('saveAsResult') : t('resultTitle'),
          onClose,
          wide: true,
          footer: [h(Button, { key: 'cancel', onClick: onClose }, t('cancel')), h(Button, { key: 'ok', variant: 'primary', onClick: save, disabled: saving }, saving ? t('saving') : t('save'))],
        },
        h(Field, { label: t('title') }, h('input', { className: 'ks-input', value: title, onChange: event => setTitle(event.target.value), maxLength: 160 })),
        h(Field, { label: t('content'), hint: 'Markdown' }, h('textarea', { className: 'ks-textarea ks-result-editor', value: content, onChange: event => setContent(event.target.value) })),
        error ? h('p', { className: 'ks-error' }, error) : null,
      )
    }

    // ------------------------------------------------------------------ CSS
    const CSS = `
.ks-page { height: 100%; min-height: 100%; overflow-y: auto; box-sizing: border-box; padding: calc(var(--dsh-frame-top-clearance, 0px) + 20px) 28px 48px; color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); font-size: 13px; }
.ks-page * { box-sizing: border-box; }
.ks-page-head, .ks-space-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 20px; }
.ks-space-head { margin: 4px 0 18px; }
.ks-title { margin: 0; font-size: 20px; font-weight: 650; letter-spacing: -0.01em; }
.ks-space-title-row { display: flex; align-items: center; gap: 10px; }
.ks-subtitle { margin: 6px 0 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 1.5; }
.ks-grow { flex: 1 1 auto; min-width: 0; }
.ks-muted { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.ks-pad { padding: 8px 10px; }
.ks-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ks-text-danger { color: var(--dsw-alias-state-error-primary) !important; }
.ks-head-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
.ks-crumb { margin-bottom: 6px; }
.ks-card-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 14px; }
.ks-card { position: relative; display: flex; flex-direction: column; gap: 12px; padding: 16px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); cursor: pointer; transition: border-color .15s ease, background .15s ease; }
.ks-card:hover { border-color: var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-mask-1, var(--dsw-alias-bg-layer-2)); }
.ks-card:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.ks-card > .ks-icon { position: absolute; right: 14px; top: 50%; transform: translateY(-50%); color: var(--dsw-alias-label-secondary); opacity: 0; transition: opacity .15s; }
.ks-card:hover > .ks-icon { opacity: 1; }
.ks-card-top { display: flex; gap: 12px; align-items: flex-start; padding-right: 18px; }
.ks-card-icon { width: 38px; height: 38px; border-radius: 10px; display: flex; align-items: center; justify-content: center; background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-brand-primary); flex: 0 0 auto; }
.ks-card-title { margin: 0; font-size: 15px; font-weight: 600; }
.ks-card-desc { margin: 4px 0 0; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.ks-card-stats { display: flex; flex-wrap: wrap; gap: 6px 14px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.ks-card-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.ks-meta-row { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 10px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.ks-meta-row span { display: inline-flex; align-items: center; gap: 2px; }
.ks-btn { display: inline-flex; align-items: center; justify-content: center; gap: 6px; height: 32px; padding: 0 12px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font: inherit; font-size: 12.5px; cursor: pointer; white-space: nowrap; transition: background .12s ease, border-color .12s ease, opacity .12s; }
.ks-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-mask-1, var(--dsw-alias-bg-layer-2)); }
.ks-btn:disabled { opacity: .5; cursor: not-allowed; }
.ks-btn-sm { height: 28px; padding: 0 9px; font-size: 12px; }
.ks-btn-primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: var(--dsw-static-neutral-00, #ffffff); }
.ks-btn-primary:hover:not(:disabled) { opacity: .9; background: var(--dsw-alias-brand-primary); }
.ks-btn-ghost { background: transparent; border-color: transparent; }
.ks-btn-ghost:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }
.ks-btn-danger { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); background: transparent; }
.ks-btn-danger:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }
.ks-icon-btn { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; padding: 0; border: 1px solid transparent; border-radius: 8px; background: transparent; color: var(--dsw-alias-label-secondary); cursor: pointer; flex: 0 0 auto; }
.ks-icon-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-mask-1, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); }
.ks-icon-btn:disabled { opacity: .4; cursor: not-allowed; }
.ks-icon-btn-danger:hover:not(:disabled) { color: var(--dsw-alias-state-error-primary); }
.ks-chip { display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border-radius: 999px; font-size: 11.5px; line-height: 1; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.ks-chip-success { color: var(--dsw-alias-state-success-primary); }
.ks-chip-danger { color: var(--dsw-alias-state-error-primary); }
.ks-chip-warn { color: var(--dsw-alias-state-warn-primary); }
.ks-chip-info { color: var(--dsw-alias-brand-primary); }
.ks-tabs { display: flex; gap: 4px; border-bottom: 1px solid var(--dsw-alias-border-l1); margin-bottom: 16px; }
.ks-tab { appearance: none; border: none; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 13px; padding: 9px 12px; border-bottom: 2px solid transparent; margin-bottom: -1px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.ks-tab:hover { color: var(--dsw-alias-label-primary); }
.ks-tab-active { color: var(--dsw-alias-label-primary); border-bottom-color: var(--dsw-alias-brand-primary); }
.ks-tab-count { font-size: 11px; padding: 1px 6px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); }
.ks-tab-body { min-height: 240px; }
.ks-task { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; padding: 12px 14px; margin-bottom: 16px; background: var(--dsw-alias-bg-layer-1); }
.ks-task-head { display: flex; justify-content: space-between; gap: 12px; align-items: baseline; flex-wrap: wrap; }
.ks-task-label { font-weight: 600; font-size: 12.5px; }
.ks-task-progress { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-top: 8px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
.ks-progress { height: 5px; border-radius: 999px; background: var(--dsw-alias-bg-layer-2); overflow: hidden; margin-top: 10px; }
.ks-progress-fill { height: 100%; background: var(--dsw-alias-brand-primary); border-radius: inherit; transition: width .3s ease; }
.ks-log { margin-top: 10px; }
.ks-log summary { cursor: pointer; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.ks-log pre { margin: 8px 0 0; max-height: 180px; overflow: auto; font-size: 11px; line-height: 1.5; background: var(--dsw-alias-bg-layer-2); padding: 10px; border-radius: 8px; white-space: pre-wrap; }
.ks-dropzone { border: 1.5px dashed var(--dsw-alias-border-l2); border-radius: 12px; padding: 26px 20px; text-align: center; background: var(--dsw-alias-bg-layer-1); transition: border-color .15s, background .15s; }
.ks-dropzone-active { border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-2); }
.ks-dropzone-icon { color: var(--dsw-alias-brand-primary); margin-bottom: 6px; }
.ks-dropzone-title { margin: 0 0 4px; font-size: 13px; font-weight: 600; }
.ks-dropzone-actions { margin-top: 12px; display: flex; justify-content: center; gap: 8px; }
.ks-upload-list { margin-top: 12px; display: flex; flex-direction: column; gap: 4px; }
.ks-upload-row { display: flex; align-items: center; gap: 8px; padding: 6px 10px; border-radius: 8px; background: var(--dsw-alias-bg-layer-1); font-size: 12px; }
.ks-file-list, .ks-result-list { margin-top: 14px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; overflow: hidden; background: var(--dsw-alias-bg-layer-1); }
.ks-file-row, .ks-result-row { display: flex; align-items: center; gap: 12px; padding: 12px 14px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.ks-file-row:last-child, .ks-result-row:last-child { border-bottom: none; }
.ks-file-row:hover, .ks-result-row:hover { background: var(--dsw-alias-bg-mask-1, var(--dsw-alias-bg-layer-2)); }
.ks-file-icon { width: 32px; height: 32px; flex: 0 0 auto; border-radius: 8px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); display: flex; align-items: center; justify-content: center; }
.ks-file-name { font-size: 13px; font-weight: 550; line-height: 1.4; }
.ks-file-meta { margin-top: 2px; color: var(--dsw-alias-label-secondary); font-size: 11.5px; }
.ks-row-actions { display: flex; align-items: center; gap: 2px; opacity: .55; transition: opacity .12s; }
.ks-file-row:hover .ks-row-actions, .ks-result-row:hover .ks-row-actions { opacity: 1; }
.ks-wiki-stats { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 14px; }
.ks-wiki-grid { display: grid; grid-template-columns: 230px minmax(0, 1fr); gap: 18px; align-items: start; }
.ks-wiki-nav { display: flex; flex-direction: column; gap: 2px; padding: 8px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); position: sticky; top: 8px; max-height: 60vh; overflow: auto; }
.ks-wiki-link { display: flex; align-items: center; gap: 8px; width: 100%; border: none; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12.5px; text-align: left; padding: 7px 9px; border-radius: 7px; cursor: pointer; }
.ks-wiki-link:hover { background: var(--dsw-alias-bg-mask-1, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); }
.ks-wiki-link-active { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-weight: 600; }
.ks-wiki-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--dsw-alias-label-secondary); opacity: .5; }
.ks-wiki-content { min-width: 0; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); padding: 18px 20px; min-height: 420px; }
.ks-wiki-toolbar { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.ks-page-summary { margin: 0 0 14px; padding: 8px 12px; border-left: 3px solid var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-2); border-radius: 0 8px 8px 0; color: var(--dsw-alias-label-secondary); font-size: 12.5px; }
.ks-wiki-editor { min-height: 420px; }
.ks-related { margin-top: 18px; padding-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); font-size: 12px; display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: center; }
.ks-link-btn { border: none; background: transparent; color: var(--dsw-alias-label-primary); text-decoration: underline; text-underline-offset: 2px; font: inherit; font-size: 12px; cursor: pointer; padding: 0; }
.ks-md { line-height: 1.75; font-size: var(--ks-read-size, 13px); overflow-wrap: anywhere; }
.ks-md h1 { font-size: 1.45em; margin: 6px 0 12px; }
.ks-md h2 { font-size: 1.22em; margin: 20px 0 8px; }
.ks-md h3 { font-size: 1.08em; margin: 16px 0 6px; }
.ks-md h4, .ks-md h5, .ks-md h6 { font-size: 1em; margin: 12px 0 6px; }
.ks-md p { margin: 8px 0; }
.ks-md ul, .ks-md ol { margin: 8px 0; padding-left: 22px; }
.ks-md li { margin: 3px 0; }
.ks-md code { background: var(--dsw-alias-bg-layer-2); padding: 1px 5px; border-radius: 5px; font-size: 0.92em; }
.ks-md pre { background: var(--dsw-alias-bg-layer-2); padding: 12px; border-radius: 8px; overflow: auto; }
.ks-md pre code { background: transparent; padding: 0; }
.ks-md blockquote { margin: 10px 0; padding: 4px 12px; border-left: 3px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); }
.ks-md hr { border: none; border-top: 1px solid var(--dsw-alias-border-l1); margin: 16px 0; }
.ks-md table { border-collapse: collapse; margin: 10px 0; width: 100%; }
.ks-md th, .ks-md td { border: 1px solid var(--dsw-alias-border-l1); padding: 6px 9px; text-align: left; }
.ks-md th { background: var(--dsw-alias-bg-layer-2); }
.ks-research { display: flex; gap: 16px; min-height: 480px; }
.ks-session-nav { width: 220px; flex: 0 0 220px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); padding: 8px; align-self: stretch; display: flex; flex-direction: column; gap: 2px; max-height: 620px; overflow: auto; }
.ks-session-nav-head { display: flex; align-items: center; justify-content: space-between; padding: 4px 4px 8px; }
.ks-section-title { margin: 0; font-size: 13px; font-weight: 650; }
.ks-section-head { display: flex; align-items: flex-end; justify-content: space-between; gap: 12px; }
.ks-session-link { display: flex; align-items: center; gap: 6px; width: 100%; border: none; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; text-align: left; padding: 7px 9px; border-radius: 7px; cursor: pointer; }
.ks-session-link:hover { background: var(--dsw-alias-bg-mask-1, var(--dsw-alias-bg-layer-2)); color: var(--dsw-alias-label-primary); }
.ks-session-link-active { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); font-weight: 600; }
.ks-chat { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); min-height: 480px; max-height: 620px; }
.ks-page-research { display: flex; flex-direction: column; overflow-y: auto; padding-bottom: 24px; }
.ks-page-research > .ks-tabpanel { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
.ks-page-research .ks-research { flex: 1 1 auto; }
.ks-page-research .ks-chat { max-height: none; }
.ks-page-research .ks-session-nav { max-height: none; }
.ks-font-ctrl { display: inline-flex; align-items: center; gap: 1px; padding: 2px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-1); flex: 0 0 auto; }
.ks-font-btn { appearance: none; border: none; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px; line-height: 1; height: 24px; min-width: 26px; padding: 0 5px; border-radius: 6px; cursor: pointer; }
.ks-font-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); }
.ks-font-btn:disabled { opacity: .35; cursor: not-allowed; }
.ks-font-value { color: var(--dsw-alias-label-secondary); font-size: 10.5px; font-variant-numeric: tabular-nums; min-width: 34px; text-align: center; user-select: none; }
.ks-chat-head { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; padding: 10px 12px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.ks-chat-title { font-size: 13px; font-weight: 600; }
.ks-messages { flex: 1 1 auto; overflow: auto; padding: 16px; display: flex; flex-direction: column; gap: 14px; }
.ks-message { max-width: 92%; border-radius: 12px; padding: 10px 14px; border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); }
.ks-message-user { align-self: flex-end; background: var(--dsw-alias-brand-primary); border-color: transparent; color: var(--dsw-static-neutral-00, #ffffff); }
.ks-message-user .ks-message-head, .ks-message-user .ks-muted { color: inherit; opacity: .8; }
.ks-message-assistant { align-self: flex-start; }
.ks-message-head { display: flex; gap: 8px; align-items: baseline; font-size: 11px; font-weight: 600; opacity: .9; }
.ks-message-body { margin-top: 5px; font-size: var(--ks-read-size, 13px); line-height: 1.7; }
.ks-message-body p { margin: 4px 0; }
.ks-pre-wrap { white-space: pre-wrap; margin: 0; }
.ks-citations { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 10px; }
.ks-citation { font-size: 10.5px; padding: 2px 7px; border-radius: 999px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-secondary); border: 1px solid var(--dsw-alias-border-l1); }
.ks-message-actions { margin-top: 8px; }
.ks-thinking { display: inline-flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-secondary); font-size: 12px; padding: 6px 2px; }
.ks-composer { border-top: 1px solid var(--dsw-alias-border-l1); padding: 10px 12px; }
.ks-composer-input { resize: vertical; min-height: 64px; }
.ks-composer-actions { display: flex; justify-content: flex-end; margin-top: 8px; }
.ks-result-editor { min-height: 300px; }
.ks-section-head { margin-bottom: 14px; }
.ks-loading { display: flex; align-items: center; gap: 8px; color: var(--dsw-alias-label-secondary); padding: 28px 0; }
.ks-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; gap: 6px; padding: 40px 20px; border: 1px dashed var(--dsw-alias-border-l1); border-radius: 12px; }
.ks-empty-icon { width: 46px; height: 46px; border-radius: 12px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary); display: flex; align-items: center; justify-content: center; margin-bottom: 4px; }
.ks-empty-title { margin: 0; font-weight: 600; font-size: 13px; }
.ks-empty-hint { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 12px; max-width: 520px; line-height: 1.6; }
.ks-banner { display: flex; align-items: flex-start; gap: 8px; padding: 10px 12px; border-radius: 10px; font-size: 12px; line-height: 1.5; margin-bottom: 14px; }
.ks-banner-warn { background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-state-warn-primary); border: 1px solid var(--dsw-alias-border-l1); }
.ks-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; margin: 8px 0 0; }
.ks-toast { position: fixed; left: 50%; bottom: 26px; transform: translateX(-50%); z-index: 100; padding: 9px 16px; border-radius: 10px; background: var(--dsw-alias-bg-overlay); color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l2); box-shadow: 0 8px 28px rgba(0,0,0,.18); font-size: 12.5px; max-width: 70vw; }
.ks-toast-error { color: var(--dsw-alias-state-error-primary); }
.ks-overlay { position: fixed; inset: 0; background: var(--dsw-alias-bg-mask-1, rgba(0,0,0,.38)); display: flex; align-items: flex-start; justify-content: center; padding: max(8vh, calc(var(--dsh-frame-overlay-top, 0px) + 16px)) 20px 20px; z-index: 90; }
.ks-modal { width: 560px; max-width: 94vw; max-height: 84vh; overflow: auto; background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l2); border-radius: 14px; box-shadow: 0 20px 60px rgba(0,0,0,.28); }
.ks-modal-wide { width: 860px; }
.ks-modal-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 18px 0; }
.ks-modal-head h2 { margin: 0; font-size: 15px; font-weight: 650; }
.ks-modal-body { padding: 16px 18px; }
.ks-modal-foot { display: flex; justify-content: flex-end; gap: 8px; padding: 0 18px 16px; }
.ks-field { display: flex; flex-direction: column; gap: 6px; margin-bottom: 14px; }
.ks-field-label { font-size: 12px; font-weight: 550; }
.ks-field-hint { font-size: 11px; color: var(--dsw-alias-label-secondary); }
.ks-input, .ks-textarea { width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; font-size: 13px; outline: none; }
.ks-input:focus, .ks-textarea:focus { border-color: var(--dsw-alias-brand-primary); }
.ks-textarea { resize: vertical; line-height: 1.6; }
.ks-composer .ks-composer-input { font-size: var(--ks-read-size, 13px); line-height: 1.65; }
.ks-confirm-text { margin: 0; font-size: 13px; line-height: 1.7; }
.ks-spinner { display: inline-block; border: 2px solid var(--dsw-alias-border-l2); border-top-color: var(--dsw-alias-brand-primary); border-radius: 50%; animation: ks-spin .8s linear infinite; vertical-align: -2px; }
@keyframes ks-spin { to { transform: rotate(360deg); } }
.ks-locator-list { display: flex; flex-direction: column; gap: 10px; max-height: 52vh; overflow: auto; margin-top: 12px; }
.ks-locator { border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 8px 10px; background: var(--dsw-alias-bg-base); }
.ks-locator-focus { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 2px rgba(77, 107, 254, .22); background: var(--dsw-alias-bg-layer-1); }
.ks-citation-link { cursor: pointer; }
.ks-citation-link:hover { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.ks-citation:disabled { cursor: default; }
.ks-recall { display: flex; gap: 8px; align-items: flex-start; flex-wrap: wrap; margin-top: 8px; padding: 7px 10px; border-radius: 8px; font-size: 12px; line-height: 1.6; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-1); border: 1px dashed var(--dsw-alias-border-l2); }
.ks-locator-label { font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-secondary); margin-bottom: 4px; }
.ks-locator-text { margin: 0; font-family: inherit; font-size: 12px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
@media (max-width: 860px) {
  .ks-wiki-grid { grid-template-columns: 1fr; }
  .ks-wiki-nav { position: static; flex-direction: row; overflow-x: auto; max-height: none; }
  .ks-research { flex-direction: column; }
  .ks-session-nav { width: auto; flex: 0 0 auto; max-height: 160px; }
  .ks-page-research .ks-session-nav { max-height: 160px; }
  .ks-file-row { flex-wrap: wrap; }
  .ks-page { padding-left: 16px; padding-right: 16px; }
}
`

    // -------------------------------------------------------------- plugin
    function apply(ctx) {
      app = { ctx }
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'knowledge-space: locale')
      ctx.effect(() => {
        const style = document.createElement('style')
        style.setAttribute('data-knowledge-space', '')
        style.textContent = CSS
        document.head.appendChild(style)
        return () => style.remove()
      }, 'knowledge-space: styles')
      const t = ctx.locale.bind(NS)
      ctx.slots.inject('main', () =>
        ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, KnowledgeSpaceApp),
      )
      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: () => t('panel'), locale: NS }, PanelIcon),
      )
    }

    return { inject: ['slots', 'locale'], apply }
  },
})
