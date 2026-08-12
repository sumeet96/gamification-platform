'use client'

import { useState, useRef } from 'react'
import { Upload, FileText, Loader2, X, CheckCircle2 } from 'lucide-react'
import { createUploadSession, confirmUpload } from './upload-actions'

export default function PdfUploader({ courseId, courseJoinCode }: { courseId: number, courseJoinCode: string }) {
  const [stagedFiles, setStagedFiles] = useState<File[]>([])
  const [isUploading, setIsUploading] = useState(false)
  const [progress, setProgress] = useState(0)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || [])
    if (files.length === 0) return
    const validFiles = files.filter(f => f.type === 'application/pdf')
    
    if (validFiles.length !== files.length) {
      alert('Only PDF files are allowed.')
    }

    // Add to staged files, avoiding duplicates by name
    setStagedFiles(prev => {
      const newFiles = [...prev]
      for (const f of validFiles) {
        if (!newFiles.some(existing => existing.name === f.name)) {
          newFiles.push(f)
        }
      }
      return newFiles
    })
    
    // Clear input
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const removeFile = (index: number) => {
    setStagedFiles(prev => prev.filter((_, i) => i !== index))
  }

  const handleUploadSubmit = async () => {
    if (stagedFiles.length === 0) return

    try {
      setIsUploading(true)
      setProgress(5) // Starting

      for (let i = 0; i < stagedFiles.length; i++) {
        const file = stagedFiles[i]
        
        // 1. Get presigned URL and DB record ID
        const { sourceId, uploadUrl } = await createUploadSession(
          courseId, 
          courseJoinCode, 
          file.name, 
          file.name.replace('.pdf', '')
        )
        
        // 2. Upload directly to Neon Object Storage
        const uploadRes = await fetch(uploadUrl, {
          method: 'PUT',
          body: file,
          headers: {
            'Content-Type': 'application/pdf',
          },
        })

        if (!uploadRes.ok) {
          throw new Error(`Failed to upload ${file.name}`)
        }

        // 3. Confirm upload with our DB
        await confirmUpload(sourceId, courseId)
        
        // Update progress based on how many files we've completed
        const currentProgress = 5 + Math.floor(((i + 1) / stagedFiles.length) * 95)
        setProgress(currentProgress)
      }
      
      // Reset after success
      setTimeout(() => {
        setIsUploading(false)
        setProgress(0)
        setStagedFiles([])
      }, 1000)

    } catch (err) {
      console.error(err)
      alert('An error occurred during upload. Please try again.')
      setIsUploading(false)
      setProgress(0)
    }
  }

  return (
    <div className="relative w-full flex flex-col gap-4">
      <input 
        type="file" 
        multiple
        accept=".pdf,application/pdf" 
        className="hidden" 
        ref={fileInputRef}
        onChange={handleFileSelect}
        disabled={isUploading}
      />
      
      <button
        onClick={() => fileInputRef.current?.click()}
        disabled={isUploading}
        className={`w-full flex flex-col items-center justify-center gap-3 p-6 border-2 border-dashed rounded-xl transition-all duration-300
          ${isUploading 
            ? 'border-emerald-500/50 bg-emerald-500/5 text-emerald-400 cursor-wait' 
            : 'border-slate-700/50 text-slate-400 bg-slate-900/50 hover:border-emerald-500/30 hover:text-emerald-400 hover:bg-emerald-500/5 cursor-pointer'
          }
        `}
      >
        <FileText className="w-8 h-8" />
        <div className="flex flex-col items-center gap-1">
          <span className="font-semibold text-sm">Select PDF Files</span>
          <span className="text-xs opacity-60">Click to browse or drag and drop</span>
        </div>
      </button>

      {/* Staged Files List */}
      {stagedFiles.length > 0 && (
        <div className="flex flex-col gap-2 bg-slate-900/40 p-4 rounded-xl border border-slate-800">
          <h4 className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-2">Staged for Upload</h4>
          <div className="flex flex-col gap-2 max-h-[200px] overflow-y-auto pr-2">
            {stagedFiles.map((file, i) => (
              <div key={i} className="flex items-center justify-between bg-slate-800/50 p-2 rounded-lg text-sm border border-slate-700/50">
                <div className="flex items-center gap-3 overflow-hidden">
                  <FileText className="w-4 h-4 text-emerald-500 flex-shrink-0" />
                  <span className="truncate text-slate-300">{file.name}</span>
                </div>
                {!isUploading && (
                  <button 
                    onClick={() => removeFile(i)}
                    className="p-1 hover:bg-red-500/20 text-slate-500 hover:text-red-400 rounded transition-colors ml-2"
                    title="Remove file"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            ))}
          </div>

          {isUploading ? (
            <div className="mt-4 flex flex-col gap-2">
              <div className="flex justify-between text-xs font-semibold text-emerald-400">
                <span>Uploading...</span>
                <span>{progress}%</span>
              </div>
              <div className="w-full h-1.5 bg-slate-800 rounded-full overflow-hidden">
                <div 
                  className="h-full bg-emerald-500 transition-all duration-300 ease-out"
                  style={{ width: `${progress}%` }}
                />
              </div>
            </div>
          ) : (
            <button
              onClick={handleUploadSubmit}
              className="mt-4 flex items-center justify-center gap-2 w-full py-2.5 bg-emerald-600 hover:bg-emerald-500 text-white font-semibold rounded-lg transition-colors shadow-lg shadow-emerald-900/20"
            >
              <Upload className="w-4 h-4" />
              Submit {stagedFiles.length} File{stagedFiles.length !== 1 ? 's' : ''}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
