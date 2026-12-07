import { Field, FormDialog } from "../../shared/ui/Form.jsx";

function parseQuota(value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error("限流与预算上限必须是大于 0 的整数，或留空表示不限。");
  }
  return parsed;
}

export function ProjectFormDialog({ project, state, request, saved, showKey, ...surface }) {
  async function submit(form) {
    const aliases = form.getAll("aliases");
    if (!aliases.length) throw new Error("至少选择一个模型别名。");
    const rpmLimit = parseQuota(form.get("rpmLimit"));
    const dailyTokenLimit = parseQuota(form.get("dailyTokenLimit"));
    const monthlyTokenLimit = parseQuota(form.get("monthlyTokenLimit"));
    if (dailyTokenLimit !== null && monthlyTokenLimit !== null && dailyTokenLimit > monthlyTokenLimit) {
      throw new Error("每日 Token 上限不能高于每月 Token 上限。");
    }
    const data = {
      name: form.get("name"),
      aliases,
      active: form.has("active"),
      rpmLimit,
      dailyTokenLimit,
      monthlyTokenLimit,
    };
    const result = await request(project ? `/projects/${project.id}` : "/projects", { method: project ? "PATCH" : "POST", data });
    if (project) await saved("项目已保存");
    else await showKey(data, result.apiKey);
  }

  return (
    <FormDialog {...surface} title={project ? "编辑项目" : "创建项目"} label={project ? "保存" : "生成项目密钥"} submit={submit}>
      <Field id="project-name" label="项目名称">
        <input id="project-name" name="name" defaultValue={project?.name ?? ""} maxLength={80}
          placeholder="例如：知识库助手" autoComplete="off" required />
      </Field>
      <fieldset className="model-checkboxes">
        <legend>允许调用的模型别名</legend>
        {state.routes.map(({ alias, api }) => (
          <label key={alias} className="checkbox-line">
            <input type="checkbox" name="aliases" value={alias} defaultChecked={project?.aliases.includes(alias)} />
            <code>{alias}</code><span className="muted">{state.apis[api]}</span>
          </label>
        ))}
      </fieldset>
      <fieldset className="quota-fields">
        <legend>限流与 Token 预算（留空不限）</legend>
        <div className="quota-grid">
          <Field id="project-rpm" label="每分钟请求 (RPM)">
            <input id="project-rpm" name="rpmLimit" type="number" min="1" max="1000000" step="1"
              defaultValue={project?.rpmLimit ?? ""} placeholder="不限" />
          </Field>
          <Field id="project-daily-tokens" label="每日 Token 上限">
            <input id="project-daily-tokens" name="dailyTokenLimit" type="number" min="1" step="1"
              defaultValue={project?.dailyTokenLimit ?? ""} placeholder="不限" />
          </Field>
          <Field id="project-monthly-tokens" label="每月 Token 上限">
            <input id="project-monthly-tokens" name="monthlyTokenLimit" type="number" min="1" step="1"
              defaultValue={project?.monthlyTokenLimit ?? ""} placeholder="不限" />
          </Field>
        </div>
      </fieldset>
      <label className="checkbox-line"><input type="checkbox" name="active" defaultChecked={project?.active !== 0} />启用项目密钥</label>
    </FormDialog>
  );
}
