import { Field, FormDialog } from "../../shared/ui/Form.jsx";

export function ProjectFormDialog({ project, state, request, saved, showKey, ...surface }) {
  async function submit(form) {
    const aliases = form.getAll("aliases");
    if (!aliases.length) throw new Error("至少选择一个模型别名。");
    const data = { name: form.get("name"), aliases, active: form.has("active") };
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
      <label className="checkbox-line"><input type="checkbox" name="active" defaultChecked={project?.active !== 0} />启用项目密钥</label>
    </FormDialog>
  );
}
