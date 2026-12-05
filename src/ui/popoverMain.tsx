import React from 'react'
import { createRoot } from 'react-dom/client'
import './styles/tokens.css'
import './styles/global.css'
import { PopoverApp } from './popover/PopoverApp'

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <PopoverApp />
  </React.StrictMode>,
)
