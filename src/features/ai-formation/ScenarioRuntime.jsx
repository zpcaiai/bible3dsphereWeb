import { useEffect, useRef, useState } from 'react'
import { t as i18nT } from '../../i18n/runtime'
import { chooseAiFormationScenario, startAiFormationScenario } from './api'
import { assertBinding, openSession } from './scenarioRelease'

export default function ScenarioRuntime({ access }) {
  const { data: { scenarios, records }, pending, run, reload } = access
  const [runtime, setRuntime] = useState(null)
  const [outcome, setOutcome] = useState('')
  const heading = useRef(null)
  const item = scenarios.find((entry) => entry.id === runtime?.scenarioId)
  // A start/choice can finish before the next records GET. From that next
  // snapshot onwards the owner's record must still be active at this revision.
  const live = item && (runtime.accepted.has(records) || records.some((record) =>
    record.id === runtime.id && record.record_type === 'scenario_session' &&
    record.status === 'active' && record.revision === runtime.revision))
  useEffect(() => {
    if (runtime && !live) setRuntime(null)
  }, [runtime, live])
  useEffect(() => { heading.current?.focus() }, [runtime?.id, outcome])

  const start = (entry) => run(
    () => startAiFormationScenario(entry.id),
    (result) => setRuntime(openSession(result, entry, records)),
  )
  const choose = (choice) => run(
    () => chooseAiFormationScenario(runtime.id, choice, runtime.revision),
    ({ session }) => {
      assertBinding(session, item)
      const status = choice === 'safety_interrupt' ? 'paused' :
        choice === 'skip' || choice === 'complete' ? 'completed' : 'active'
      if (session.id !== runtime.id || session.revision !== runtime.revision + 1 || session.status !== status) {
        throw new Error('Inconsistent scenario transition')
      }
      if (status !== 'active') {
        setRuntime(null)
        setOutcome(status)
      } else {
        setRuntime((current) => current === runtime ? { ...runtime, revision: session.revision, accepted: new WeakSet([records]) } : current)
      }
    },
  )

  return (
    <section className="aif-card aif-scenario-runtime">
      <span className="aif-eyebrow">VERSION-PINNED · NO FREE TEXT</span>
      <h3>{i18nT('安全情境运行时')}</h3>
      {outcome && <div>
        <p ref={heading} tabIndex={-1} role="status">{outcome === 'paused' ? i18nT('已暂停') : i18nT('已完成')}</p>
        <button type="button" onClick={reload}>{i18nT('← 返回列表')}</button>
      </div>}
      {!outcome && !live && <div className="aif-scenario-list">{scenarios.map((entry) => (
        <article key={entry.id}>
          <h4>{entry.title}</h4>
          <p>{entry.trigger}</p>
          <button type="button" disabled={pending} onClick={() => start(entry)}>{i18nT('开始情境')}</button>
        </article>
      ))}</div>}
      {live && <article className="aif-scenario-session">
        <h4 tabIndex={-1} ref={heading}>{item.title}</h4>
        <p>{item.trigger}</p>
        <p>{item.formationTension}</p>
        <div>
          {runtime.choices.map((choice) => (
            <button type="button" key={choice.id} onClick={() => choose(choice.id)} disabled={pending}>{choice.label}</button>
          ))}
          <button type="button" onClick={() => choose('safety_interrupt')} disabled={pending}>{i18nT('停止')}</button>
        </div>
        <small>{i18nT('本会话只保存受限选择 ID，不保存自由文本，也不生成人格或属灵风险画像。')}</small>
      </article>}
    </section>
  )
}
