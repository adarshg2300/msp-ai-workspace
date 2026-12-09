import type { Metadata } from 'next';
import { ProjectsView } from '@/features/projects/components/ProjectsView';

export const metadata: Metadata = {
  title: 'Projects',
  description: 'Onboard repositories and inspect per-project CLAUDE.md context layers and branch protection readiness.',
};

export default function ProjectsPage() {
  return <ProjectsView />;
}
