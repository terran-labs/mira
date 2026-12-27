import { exhibits as structures } from './structures'
import { exhibits as flora } from './flora'
import { exhibits as vehicles } from './vehicles'
import { exhibits as creatures } from './life'
import { exhibits as effects } from './effects'

import { exhibits as specimens } from './specimens'
import { exhibits as chime } from '../../world/chime/labExhibit'
import { exhibits as murmur } from './murmur'

export const exhibits = [...structures, ...flora, ...vehicles, ...creatures, ...effects, ...specimens, ...chime, ...murmur]
