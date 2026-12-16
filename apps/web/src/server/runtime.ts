import { Layer, ManagedRuntime } from 'effect'
import { BlastMeshRepoLive } from './repo'
import { BlastMeshServiceLive } from './service'

export const AppLayer = BlastMeshServiceLive.pipe(
  Layer.provide(BlastMeshRepoLive),
)

export const appRuntime = ManagedRuntime.make(AppLayer)
