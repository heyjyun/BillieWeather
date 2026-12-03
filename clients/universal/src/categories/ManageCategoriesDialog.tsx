// The single "Manage Categories & Tags" entry point (spec item 1), replacing the old always-visible
// AI panel and add-category form. Category create/rename/move/merge/delete (delete requires picking a
// category to move its transactions to — never silently orphans them) and tag create/rename/delete,
// all in one in-page dialog. Uses the local InlineDialog (Dialog.tsx), not components/common.tsx's
// version, because that one needs the Tauri app's context providers.
import { useState } from "react";
import { InlineDialog } from "./Dialog";
import type { CategoryNode, TagRow } from "./model";
import type { CategoriesBackend } from "./backend";
import type { PageMessages } from "./categoriesMessages";
import { fill } from "./categoriesMessages";

function flatten(nodes: CategoryNode[]): CategoryNode[] {
  return nodes.flatMap((node) => [node, ...flatten(node.children)]);
}

type Tab = "categories" | "tags";

export function ManageCategoriesDialog({ tree, tags, c, backend, onChanged, onClose }: {
  tree: CategoryNode[]; tags: TagRow[]; c: PageMessages; backend: CategoriesBackend; onChanged: () => void; onClose: () => void;
}) {
  const [tab, setTab] = useState<Tab>("categories");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const names = flatten(tree);
  // Rename/move/merge/delete are id-based routes (CategoryNode#id); every node CategoryTree hands back
  // has a backing Finance::Category row (seeded for defaults too), so this is effectively "all of them",
  // same as the no-JS fallback's per-category arrange/rename/delete/merge forms.
  const editable = names.filter((n) => n.id);

  // Category: add
  const [newName, setNewName] = useState("");
  const [newParent, setNewParent] = useState("");
  const [newKind, setNewKind] = useState<"expense" | "income">("expense");

  // Category: rename / move / merge / delete target selection
  const [selected, setSelected] = useState("");
  const [renameTo, setRenameTo] = useState("");
  const [moveTo, setMoveTo] = useState("");
  const [mergeTo, setMergeTo] = useState("");
  const [deleteTo, setDeleteTo] = useState("");
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  // Tags
  const [newTag, setNewTag] = useState("");
  const [tagSelected, setTagSelected] = useState("");
  const [tagRenameTo, setTagRenameTo] = useState("");
  const [confirmingTagDelete, setConfirmingTagDelete] = useState(false);

  const guard = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const addCategory = () => guard(async () => {
    if (!newName.trim()) return;
    await backend.createCategory(newName.trim(), newParent || null, newKind);
    setNewName("");
    setNewParent("");
  });

  const selectedNode = editable.find((n) => n.id === selected) ?? null;

  const rename = () => guard(async () => {
    if (!selected || !renameTo.trim()) return;
    await backend.renameCategory(selected, renameTo.trim());
    setRenameTo("");
  });

  const move = () => guard(async () => {
    if (!selected) return;
    await backend.moveCategory(selected, moveTo || null);
    setMoveTo("");
  });

  const merge = () => guard(async () => {
    if (!selected || !mergeTo || selectedNode?.name === mergeTo) return;
    await backend.mergeCategory(selected, mergeTo);
    setSelected("");
    setMergeTo("");
  });

  const destroy = () => guard(async () => {
    if (!selected || !deleteTo) return;
    await backend.deleteCategory(selected, deleteTo);
    setSelected("");
    setDeleteTo("");
    setConfirmingDelete(false);
  });

  const addTag = () => guard(async () => {
    if (!newTag.trim()) return;
    await backend.createTag(newTag.trim());
    setNewTag("");
  });

  const renameTag = () => guard(async () => {
    if (!tagSelected || !tagRenameTo.trim()) return;
    await backend.renameTag(tagSelected, tagRenameTo.trim());
    setTagRenameTo("");
  });

  const destroyTag = () => guard(async () => {
    if (!tagSelected) return;
    await backend.deleteTag(tagSelected);
    setTagSelected("");
    setConfirmingTagDelete(false);
  });

  return (
    <InlineDialog role="dialog" label={c.manageTitle} className="bw-panel cat-manage-dialog" onCancel={onClose}>
      <div className="bw-panel-heading">
        <h2>{c.manageTitle}</h2>
        <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={onClose}>{c.close}</button>
      </div>
      <div className="cat-manage-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "categories"} className={tab === "categories" ? "cat-tab-active" : ""} onClick={() => setTab("categories")}>{c.manageDialog.categoriesTab}</button>
        <button type="button" role="tab" aria-selected={tab === "tags"} className={tab === "tags" ? "cat-tab-active" : ""} onClick={() => setTab("tags")}>{c.manageDialog.tagsTab}</button>
      </div>
      {error && <p className="bw-message bw-message-error" role="alert">{error}</p>}

      {tab === "categories" ? (
        <div className="cat-manage-body">
          <fieldset disabled={busy}>
            <legend>{c.manageDialog.add}</legend>
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={c.manageDialog.newPlaceholder} aria-label={c.manageDialog.newName} />
            <select value={newParent} onChange={(e) => setNewParent(e.target.value)} aria-label={c.manageDialog.parentLabel}>
              <option value="">{c.manageDialog.noParent}</option>
              {names.map((n) => <option key={n.name} value={n.name}>{"— ".repeat(n.depth)}{n.name}</option>)}
            </select>
            {!newParent && (
              <select value={newKind} onChange={(e) => setNewKind(e.target.value as "expense" | "income")} aria-label={c.manageDialog.kindLabel}>
                <option value="expense">{c.manageDialog.kindExpense}</option>
                <option value="income">{c.manageDialog.kindIncome}</option>
              </select>
            )}
            <button type="button" className="bw-button bw-button-dark bw-button-small" disabled={!newName.trim()} onClick={() => void addCategory()}>{c.manageDialog.add}</button>
          </fieldset>

          <fieldset disabled={busy}>
            <legend>{c.manageDialog.rename} / {c.manageDialog.move} / {c.manageDialog.merge} / {c.manageDialog.delete}</legend>
            <select value={selected} onChange={(e) => { setSelected(e.target.value); setConfirmingDelete(false); }} aria-label={c.manageDialog.renameLabel}>
              <option value="">{c.manageDialog.noParent}</option>
              {editable.map((n) => <option key={n.id} value={n.id ?? ""}>{"— ".repeat(n.depth)}{n.name}</option>)}
            </select>

            {selected && (
              <div className="cat-manage-row">
                <input value={renameTo} onChange={(e) => setRenameTo(e.target.value)} placeholder={c.manageDialog.renameLabel} />
                <button type="button" className="bw-button bw-button-small" disabled={!renameTo.trim()} onClick={() => void rename()}>{c.manageDialog.rename}</button>
              </div>
            )}

            {selected && (
              <div className="cat-manage-row">
                <select value={moveTo} onChange={(e) => setMoveTo(e.target.value)} aria-label={c.manageDialog.moveUnder}>
                  <option value="">{c.manageDialog.noParent}</option>
                  {names.filter((n) => n.name !== selectedNode?.name).map((n) => <option key={n.name} value={n.name}>{"— ".repeat(n.depth)}{n.name}</option>)}
                </select>
                <button type="button" className="bw-button bw-button-small" onClick={() => void move()}>{c.manageDialog.move}</button>
              </div>
            )}

            {selected && (
              <div className="cat-manage-row">
                <select value={mergeTo} onChange={(e) => setMergeTo(e.target.value)} aria-label={c.manageDialog.mergeInto}>
                  <option value="">{c.manageDialog.mergeInto}</option>
                  {names.filter((n) => n.name !== selectedNode?.name).map((n) => <option key={n.name} value={n.name}>{"— ".repeat(n.depth)}{n.name}</option>)}
                </select>
                <button type="button" className="bw-button bw-button-small" disabled={!mergeTo} onClick={() => void merge()}>{c.manageDialog.merge}</button>
              </div>
            )}

            {selected && (
              <div className="cat-manage-row">
                <select value={deleteTo} onChange={(e) => setDeleteTo(e.target.value)} aria-label={c.manageDialog.deleteMoveTo}>
                  <option value="">{c.manageDialog.deleteMoveTo}</option>
                  {names.filter((n) => n.name !== selectedNode?.name).map((n) => <option key={n.name} value={n.name}>{"— ".repeat(n.depth)}{n.name}</option>)}
                </select>
                {!confirmingDelete ? (
                  <button type="button" className="bw-button bw-button-small bw-button-outline" disabled={!deleteTo} onClick={() => setConfirmingDelete(true)}>{c.manageDialog.delete}</button>
                ) : (
                  <>
                    <span className="bw-caption">{fill(c.manageDialog.deleteConfirm, { name: selectedNode?.name ?? "" })}</span>
                    <button type="button" className="bw-button bw-button-small bw-button-dark" onClick={() => void destroy()}>{c.manageDialog.save}</button>
                    <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={() => setConfirmingDelete(false)}>{c.manageDialog.cancel}</button>
                  </>
                )}
              </div>
            )}
          </fieldset>
        </div>
      ) : (
        <div className="cat-manage-body">
          <fieldset disabled={busy}>
            <legend>{c.manageDialog.addTag}</legend>
            <input value={newTag} onChange={(e) => setNewTag(e.target.value)} placeholder={c.manageDialog.newTagName} aria-label={c.manageDialog.newTagName} />
            <button type="button" className="bw-button bw-button-dark bw-button-small" disabled={!newTag.trim()} onClick={() => void addTag()}>{c.manageDialog.addTag}</button>
          </fieldset>

          {tags.length === 0 ? <p>{c.tags.none}</p> : (
            <fieldset disabled={busy}>
              <legend>{c.manageDialog.renameTag} / {c.manageDialog.deleteTag}</legend>
              <select value={tagSelected} onChange={(e) => { setTagSelected(e.target.value); setConfirmingTagDelete(false); }}>
                <option value="">{c.manageDialog.newTagName}</option>
                {tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              {tagSelected && (
                <div className="cat-manage-row">
                  <input value={tagRenameTo} onChange={(e) => setTagRenameTo(e.target.value)} placeholder={c.manageDialog.renameTag} />
                  <button type="button" className="bw-button bw-button-small" disabled={!tagRenameTo.trim()} onClick={() => void renameTag()}>{c.manageDialog.renameTag}</button>
                  {!confirmingTagDelete ? (
                    <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={() => setConfirmingTagDelete(true)}>{c.manageDialog.deleteTag}</button>
                  ) : (
                    <>
                      <span className="bw-caption">{fill(c.manageDialog.deleteTagConfirm, { name: tags.find((t) => t.id === tagSelected)?.name ?? "" })}</span>
                      <button type="button" className="bw-button bw-button-small bw-button-dark" onClick={() => void destroyTag()}>{c.manageDialog.save}</button>
                      <button type="button" className="bw-button bw-button-small bw-button-outline" onClick={() => setConfirmingTagDelete(false)}>{c.manageDialog.cancel}</button>
                    </>
                  )}
                </div>
              )}
            </fieldset>
          )}
        </div>
      )}
    </InlineDialog>
  );
}
