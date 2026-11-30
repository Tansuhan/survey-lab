// Remove every child of a group and free its GPU resources.
export function disposeGroup(group) {
  for (const obj of [...group.children]) {
    obj.traverse((c) => {
      c.geometry?.dispose();
      if (c.material) {
        if (Array.isArray(c.material)) c.material.forEach((m) => m.dispose());
        else c.material.dispose();
      }
    });
    group.remove(obj);
  }
}
