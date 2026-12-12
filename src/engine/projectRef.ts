import { useEditorStore } from '../store/editorStore';
import type { ProjectRef } from '../../shared/types';

export function currentProjectRef():ProjectRef {
  const {projectName,projectId,currentProjectPath} = useEditorStore.getState();
  return {name:projectName,projectId,projectPath:currentProjectPath};
}
