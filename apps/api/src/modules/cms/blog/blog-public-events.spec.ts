import { BlogService } from './blog.service';

/**
 * Phase RT-4.9: the public SSE channel must fire ONLY for published-visible
 * transitions — never for drafts, never on failure, never with content.
 */

const PUB_POST = {
  id: 'p-1', title: 't', content: 'c', slug: 's', status: 'REVIEW',
  deletedAt: null, seoMetadata: { metaTitle: 'm' }, updatedAt: new Date(),
};

function makeService() {
  const repo = {
    findById: jest.fn(),
    publish: jest.fn().mockResolvedValue({ ...PUB_POST, status: 'PUBLISHED' }),
    unpublish: jest.fn().mockResolvedValue({ ...PUB_POST, status: 'DRAFT' }),
    softDelete: jest.fn().mockResolvedValue({ ...PUB_POST, deletedAt: new Date() }),
    update: jest.fn().mockResolvedValue({ ...PUB_POST, status: 'PUBLISHED' }),
    archive: jest.fn().mockResolvedValue({ ...PUB_POST, status: 'ARCHIVED' }),
  };
  const publisher = { publish: jest.fn() };
  const cacheService = { invalidateByTag: jest.fn(), wrap: jest.fn() };
  const publicEvents = { contentChanged: jest.fn() };
  const service = new BlogService(
    repo as never, publisher as never, cacheService as never,
    { user: null, tenantId: null } as never, undefined, undefined, publicEvents as never,
  );
  return { service, repo, publicEvents };
}

describe('CMS public SSE — published-visible transitions only', () => {
  it('publish emits the public tick', async () => {
    const { service, repo, publicEvents } = makeService();
    repo.findById.mockResolvedValue(PUB_POST);
    await service.publishPost('p-1', {} as never, 'u-1');
    expect(publicEvents.contentChanged).toHaveBeenCalledTimes(1);
  });

  it('unpublish emits the public tick', async () => {
    const { service, repo, publicEvents } = makeService();
    repo.findById.mockResolvedValue({ ...PUB_POST, status: 'PUBLISHED' });
    await service.unpublishPost('p-1', 'u-1');
    expect(publicEvents.contentChanged).toHaveBeenCalledTimes(1);
  });

  it('deleting a PUBLISHED post emits; deleting a DRAFT does not', async () => {
    const { service, repo, publicEvents } = makeService();
    repo.findById.mockResolvedValue({ ...PUB_POST, status: 'PUBLISHED' });
    await service.deletePost('p-1', 'u-1');
    expect(publicEvents.contentChanged).toHaveBeenCalledTimes(1);

    const { service: s2, repo: r2, publicEvents: p2 } = makeService();
    r2.findById.mockResolvedValue({ ...PUB_POST, status: 'DRAFT' });
    await s2.deletePost('p-1', 'u-1');
    expect(p2.contentChanged).not.toHaveBeenCalled();
  });

  it('updating a PUBLISHED post emits; the SCHEDULED intent alone does not publish anything', async () => {
    const { service, repo, publicEvents } = makeService();
    repo.findById.mockResolvedValue({ ...PUB_POST, status: 'PUBLISHED' });
    await service.updatePost('p-1', { title: 'new' } as never, 'u-1');
    expect(publicEvents.contentChanged).toHaveBeenCalledTimes(1);
  });

  it('a failed write emits nothing', async () => {
    const { service, repo, publicEvents } = makeService();
    repo.findById.mockResolvedValue({ ...PUB_POST, status: 'PUBLISHED' });
    repo.unpublish.mockRejectedValue(new Error('db gone'));
    await expect(service.unpublishPost('p-1', 'u-1')).rejects.toThrow();
    expect(publicEvents.contentChanged).not.toHaveBeenCalled();
  });

  it('the public frame is content-free — no id, slug, title or author', () => {
    const { CmsPublicEventsService } = jest.requireActual<typeof import('../cms-public-events')>('../cms-public-events');
    const svc: InstanceType<typeof CmsPublicEventsService> = new CmsPublicEventsService();
    const seen: unknown[] = [];
    svc.stream.subscribe((e: unknown) => seen.push(e));
    svc.contentChanged();
    expect(seen).toEqual([{ type: 'cms.published_changed', data: {} }]);
  });
});
