import json
import os
from pathlib import Path
import subprocess

task = Path(__file__).resolve().parent
rows = json.loads(subprocess.check_output([os.environ['HERDR_BIN_PATH'], 'pane', 'list', '--workspace', 'w2M'], encoding='utf-8'))['result']['panes']
results = []
for row in rows:
    if row.get('agent') != 'pi':
        continue
    session_path = row.get('agent_session', {}).get('value')
    entries = []
    if session_path and Path(session_path).is_file():
        for line in Path(session_path).read_text(encoding='utf-8').splitlines():
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            if entry.get('type') == 'message':
                entries.append(entry)
    assistants = [entry for entry in entries if entry.get('message', {}).get('role') == 'assistant']
    final = assistants[-1] if assistants else {}
    message = final.get('message', {})
    texts = [part.get('text', '') for part in message.get('content', []) if part.get('type') == 'text']
    result = dict(pane=row['pane_id'], status=row.get('agent_status'), session=session_path,
                  timestamp=final.get('timestamp'), stop_reason=message.get('stopReason'),
                  handoff='\n'.join(texts), last_message_role=entries[-1].get('message', {}).get('role') if entries else None)
    results.append(result)
(task / 'pi-results.json').write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding='utf-8')
for result in results:
    print(json.dumps({key: result[key] for key in ('pane', 'status', 'stop_reason', 'last_message_role')}, ensure_ascii=True))
