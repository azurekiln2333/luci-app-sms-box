"""Task-local Herdr dispatcher and confirmed-failure retry monitor."""
import argparse
import datetime as dt
import json
import os
from pathlib import Path
import re
import subprocess
import time

HERE = Path(__file__).resolve().parent
WORKERS = json.loads((HERE / 'dispatch.json').read_text(encoding='utf-8'))
LOG = HERE / 'pi-monitor.jsonl'
STATE = HERE / 'pi-monitor-state.json'
HERDR = os.environ.get('HERDR_BIN_PATH', 'herdr')


def log(kind, **data):
    event = dict(at=dt.datetime.now(dt.timezone.utc).isoformat(), kind=kind, **data)
    with LOG.open('a', encoding='utf-8') as out:
        out.write(json.dumps(event, ensure_ascii=False) + '\n')
    print(json.dumps(event, ensure_ascii=True), flush=True)


def call(*args):
    result = subprocess.run([HERDR, *args], capture_output=True, text=True,
                            encoding='utf-8', errors='replace', timeout=25)
    raw = result.stdout.strip() or result.stderr.strip()
    try:
        payload = json.loads(raw)
    except ValueError:
        return {'error': {'message': raw[:1000]}, 'exit': result.returncode}
    return payload


def session_tail(path):
    if not path or not Path(path).is_file():
        return None
    with Path(path).open('rb') as handle:
        handle.seek(max(0, Path(path).stat().st_size - 60000))
        lines = handle.read().decode('utf-8', errors='replace').splitlines()
    messages = []
    for line in lines:
        try:
            item = json.loads(line)
        except ValueError:
            continue
        if item.get('type') == 'message':
            messages.append(item)
    return messages[-1] if messages else None


def pane_rows():
    response = call('pane', 'list', '--workspace', 'w2M')
    if 'error' in response:
        log('observation_error', error=response['error'])
        return None
    return {row['pane_id']: row for row in response['result']['panes']}


def dispatch(state):
    rows = pane_rows()
    if rows is None:
        return
    for worker in WORKERS:
        pane = worker['pane']
        if state.get(pane, {}).get('submitted'):
            continue
        row = rows.get(pane, {})
        if row.get('agent') != 'pi' or row.get('agent_status') not in ('idle', 'done'):
            log('dispatch_deferred', pane=pane, row=row)
            continue
        response = call('agent', 'prompt', pane, worker['prompt'])
        entry = dict(submitted='error' not in response, role=worker['role'],
                     retries=0, sent_at=time.time(), last_failure=None)
        state[pane] = entry
        log('dispatch', pane=pane, role=worker['role'], response=response)
        save(state)


def save(state):
    STATE.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding='utf-8')


def observe(state, auto_retry):
    rows = pane_rows()
    if rows is None:
        return
    for worker in WORKERS:
        pane = worker['pane']
        row = rows.get(pane)
        entry = state.setdefault(pane, {'submitted': False, 'retries': 0})
        if not row or row.get('agent') != 'pi':
            log('agent_missing', pane=pane)
            continue
        status = row.get('agent_status', 'unknown')
        session = row.get('agent_session', {}).get('value')
        tail = session_tail(session)
        if entry.get('status') != status:
            log('lifecycle', pane=pane, status=status, session=session)
        entry.update(status=status, session=session)
        if status not in ('idle', 'done') or not entry.get('submitted'):
            continue
        read = call('agent', 'read', pane, '--source', 'recent-unwrapped', '--lines', '45')
        recent = json.dumps(read, ensure_ascii=False)
        # A pending Pi-native retry is a live attempt, never resubmit over it.
        if re.search(r'Retrying (in|after)|retry in \d|重试中|正在重试', recent, re.I):
            continue
        msg = (tail or {}).get('message', {})
        # Only the last assistant message can establish a settled provider failure.
        # A successful tool result or later assistant answer supersedes old errors.
        stopped = msg.get('role') == 'assistant' and (
            msg.get('stopReason') in ('error', 'length') or bool(msg.get('errorMessage')))
        terminal_error = tail is None and bool(re.search(
            r'Error:.*(?:429|500|502|503|504|fetch failed|ECONN|timeout|overloaded)|request failed|connection error|upstream.*error|Response was truncated before completion', recent, re.I))
        if not (stopped or terminal_error):
            continue
        signature = json.dumps(tail, ensure_ascii=False) if stopped else recent
        if entry.get('last_failure') == signature:
            continue
        if time.time() - entry.get('sent_at', 0) < 20:
            continue
        log('confirmed_failure', pane=pane, message=msg.get('errorMessage'),
            stop_reason=msg.get('stopReason'), terminal=recent[-2200:])
        if not auto_retry:
            continue
        # Keep retrying during this monitor run; backoff grows to 120 seconds.
        backoff = min(120, 15 * (2 ** min(entry.get('retries', 0), 3)))
        if time.time() - entry.get('sent_at', 0) < backoff:
            continue
        response = call('agent', 'prompt', pane,
                        'The previous provider request failed or was truncated. Continue the assigned task from the current worktree. Write and execute the deliverables now rather than restarting extended planning. Preserve other agents edits. Original assignment:\n' + worker['prompt'])
        log('retry', pane=pane, attempt=entry.get('retries', 0) + 1, response=response)
        if 'error' not in response:
            entry.update(retries=entry.get('retries', 0) + 1, sent_at=time.time(), last_failure=signature)
    save(state)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--dispatch', action='store_true')
    parser.add_argument('--watch', action='store_true')
    parser.add_argument('--auto-retry', action='store_true')
    args = parser.parse_args()
    if os.environ.get('HERDR_ENV') != '1':
        raise SystemExit('Must run from the authorized Herdr environment')
    state = json.loads(STATE.read_text(encoding='utf-8')) if STATE.exists() else {}
    if args.dispatch:
        dispatch(state)
    while True:
        try:
            observe(state, args.auto_retry)
        except (OSError, subprocess.TimeoutExpired, ValueError, KeyError) as error:
            log('observation_error', error=str(error))
        if not args.watch:
            break
        time.sleep(12)


if __name__ == '__main__':
    main()
