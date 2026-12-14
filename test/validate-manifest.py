"""Validate manifest.yml structure against the Forge manifest rules that
can be checked without auth (run with: python3 test/validate-manifest.py).

Checks: YAML parses; the four target modules plus actions and functions
are present; every key matches ^[a-zA-Z0-9_-]+$; every action referenced
by rovo:agent, rovo:skill and rovo:mcp exists as an action module; every
function referenced by the panel resolver and the actions exists as a
function module; the panel resource key exists; name length limits
(agent 30, MCP 30, skill 55, rovo tag 8); scopes are non-empty strings;
the runtime is a supported Node.js runtime; no Forge LLM module or
scope is present.
"""
import re
import sys

import yaml

KEY_RE = re.compile(r'^[a-zA-Z0-9_-]+$')
MANIFEST = 'manifest.yml'

failures = []


def check(condition, message):
    print(('ok - ' if condition else 'FAIL - ') + message)
    if not condition:
        failures.append(message)


with open(MANIFEST, encoding='utf-8') as handle:
    manifest = yaml.safe_load(handle)

check(isinstance(manifest, dict), 'manifest.yml parses as YAML')
modules = manifest.get('modules', {})
check('jira:issuePanel' in modules, 'module jira:issuePanel present')
check('rovo:agent' in modules, 'module rovo:agent present')
check('rovo:skill' in modules, 'module rovo:skill present')
check('rovo:mcp' in modules, 'module rovo:mcp present')
check('action' in modules, 'module action present')
check('function' in modules, 'module function present')

# Every key matches the Forge key pattern.
for module_name, entries in modules.items():
    for entry in entries or []:
        key = entry.get('key')
        check(bool(key) and bool(KEY_RE.match(key)),
              f'key "{key}" of {module_name} matches ^[a-zA-Z0-9_-]+$')

# Referenced actions exist.
action_keys = {entry['key'] for entry in modules.get('action', [])}
for agent in modules.get('rovo:agent', []):
    for action_key in agent.get('actions', []):
        check(action_key in action_keys,
              f'agent action "{action_key}" exists as an action module')
    for skill_key in agent.get('skills', []):
        check(any(s.get('key') == skill_key for s in modules.get('rovo:skill', [])),
              f'agent skill "{skill_key}" exists as a rovo:skill module')
    check(len(agent.get('name', '')) <= 30,
          f'agent name "{agent.get("name")}" is at most 30 characters')
for skill in modules.get('rovo:skill', []):
    for tool_key in (skill.get('dependencies', {}) or {}).get('tools', []):
        check(tool_key in action_keys,
              f'skill tool "{tool_key}" exists as an action module')
for mcp in modules.get('rovo:mcp', []):
    for tool_key in mcp.get('tools', []):
        check(tool_key in action_keys,
              f'mcp tool "{tool_key}" exists as an action module')
    check(len(mcp.get('name', '')) <= 30,
          f'mcp name "{mcp.get("name")}" is at most 30 characters')

# Referenced functions exist.
function_keys = {entry['key'] for entry in modules.get('function', [])}
for panel in modules.get('jira:issuePanel', []):
    resolver_fn = (panel.get('resolver') or {}).get('function')
    check(resolver_fn in function_keys,
          f'panel resolver function "{resolver_fn}" exists')
    check(panel.get('render') == 'native', 'panel render is native (UI Kit)')
    check(bool(panel.get('title')), 'panel has a title')
    check(bool(panel.get('icon')), 'panel has an icon')
for action in modules.get('action', []):
    check(action.get('function') in function_keys,
          f'action "{action.get("key")}" function exists')
    check(action.get('actionVerb') in ('GET', 'POST', 'TRIGGER'),
          f'action "{action.get("key")}" has a valid actionVerb')

# The panel resource key exists.
resource_keys = {entry['key'] for entry in manifest.get('resources', [])}
for panel in modules.get('jira:issuePanel', []):
    check(panel.get('resource') in resource_keys,
          f'panel resource "{panel.get("resource")}" exists')

# rovo:agent prompt must resolve to file CONTENT, not a literal path.
# Forge reads a bare path ("prompts/prompt.md") as literal prompt text,
# so the only accepted file form is the documented resource reference
# "resource:<resource-key>;<file>" with the resource declared in
# `resources:` (its path is the directory) and the file present on disk
# with non-trivial content. An inline prompt is also accepted, but it
# must look like prose, never like a bare file path.
import os

resource_paths = {
    entry['key']: entry.get('path', '')
    for entry in manifest.get('resources', [])
}
for agent in modules.get('rovo:agent', []):
    prompt = agent.get('prompt', '')
    check(bool(prompt), 'agent prompt is present')
    resource_match = re.match(r'^resource:([A-Za-z0-9_-]+);(.+)$', prompt or '')
    if resource_match:
        prompt_resource_key, prompt_file = resource_match.groups()
        check(prompt_resource_key in resource_paths,
              f'agent prompt resource "{prompt_resource_key}" is declared in resources')
        prompt_path = os.path.join(
            resource_paths.get(prompt_resource_key, ''), prompt_file)
        check(os.path.isfile(prompt_path),
              f'agent prompt file "{prompt_path}" exists')
        prompt_content = ''
        if os.path.isfile(prompt_path):
            with open(prompt_path, encoding='utf-8') as handle:
                prompt_content = handle.read()
        check(len(prompt_content.strip()) > len(prompt),
              'agent prompt resolves to file content, not the literal path')
        check(prompt_content.strip() != prompt.strip(),
              'agent prompt content differs from the resource reference')
    else:
        check(not re.match(r'^[\w./-]+\.(md|txt)$', (prompt or '').strip()),
              'agent prompt is not a bare file path (Forge would read it literally)')
        check(len((prompt or '').strip()) > 50,
              'inline agent prompt is substantive prose')

# Skill source directories exist.
for skill in modules.get('rovo:skill', []):
    source_dir = (skill.get('source') or {}).get('dir')
    check(bool(source_dir) and os.path.isdir(source_dir),
          f'skill source dir "{source_dir}" exists')
    skill_md = os.path.join(source_dir or '', 'SKILL.md')
    check(os.path.isfile(skill_md), f'skill file "{skill_md}" exists')
    if os.path.isfile(skill_md):
        with open(skill_md, encoding='utf-8') as handle:
            frontmatter = handle.read(500)
        name_match = re.search(r'^name:\s*(\S+)', frontmatter, re.M)
        check(bool(name_match) and name_match.group(1) == os.path.basename(source_dir),
              'skill frontmatter name matches its directory name')
        check(bool(name_match) and len(name_match.group(1)) <= 55,
              'skill name is at most 55 characters')

# Scopes, runtime, app.rovo metadata.
scopes = (manifest.get('permissions') or {}).get('scopes', [])
check(len(scopes) > 0, 'at least one scope is declared')
check(all(isinstance(scope, str) and scope for scope in scopes),
      'all scopes are non-empty strings')
check('read:jira-work' in scopes, 'scope read:jira-work present')
runtime = ((manifest.get('app') or {}).get('runtime') or {}).get('name')
check(runtime in ('nodejs22.x', 'nodejs24.x'),
      f'runtime "{runtime}" is a supported Node.js runtime')
rovo = (manifest.get('app') or {}).get('rovo', {})
check(len(rovo.get('tag', '')) <= 8, 'app.rovo tag is at most 8 characters')
check(bool(rovo.get('description')), 'app.rovo description is present')

# No Forge LLM anywhere in the manifest.
manifest_text = open(MANIFEST, encoding='utf-8').read()
check('llm' not in manifest_text.lower(), 'no Forge LLM reference in manifest')
check('agentConnector' not in manifest_text, 'no rovo:agentConnector module')
check('license' not in manifest, 'no license in manifest (keeps the installation-link path open)')

if failures:
    print(f'Manifest validation failed: {len(failures)} check(s).')
    sys.exit(1)
print('Manifest validation passed.')
