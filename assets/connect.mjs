// Only retry startup. Once connected PeerJS manages reconnects.
export async function enterRoom(create, host, code, ref, notify, timeout = host ? 9000 : 14000) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const room = create()
    room.freshIce = attempt > 0
    ref.current = room
    let timer, detail
    const report = room.callbacks.onError
    room.callbacks.onError = message => { detail = message }
    try {
      const deadline = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(room.myId
          ? 'Нет прямого соединения с ведущим. Проверьте, открыт ли зал, или попробуйте другую сеть.'
          : 'Сервер подключения не ответил. Проверьте сеть и повторите попытку.')), timeout)
      })
      const id = await Promise.race([host ? room.initHost(code) : room.joinRoom(code), deadline])
      room.callbacks.onError = report
      return id
    } catch (error) {
      const message = detail || error.message
      room.peer?.removeAllListeners()
      room.destroy()
      ref.current = null
      if (attempt || ['peer-unavailable','invalid-id','invalid-key','browser-incompatible'].includes(error.type))
        throw new Error(message || 'Не удалось подключиться. Попробуйте ещё раз.')
      notify('Повторяем подключение…', 'info')
      await new Promise(resolve => setTimeout(resolve, 800))
    } finally {
      clearTimeout(timer)
    }
  }
}
