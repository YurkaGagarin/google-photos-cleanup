#!/usr/bin/env python3
"""
Extract only .json files from a Google Takeout ZIP archive.
Handles UTF-8/cp437 encoding issues with Cyrillic folder names.

Usage: python3 extract_json_from_zip.py <zip_path> <output_dir>
Exit codes:
  0 = success
  1 = error
"""

import sys
import os
import zipfile

def extract_json_files(zip_path, output_dir):
    """Extract only .json files from a ZIP, handling encoding issues."""
    
    if not os.path.exists(zip_path):
        print(f"ERROR: File not found: {zip_path}", file=sys.stderr)
        return 1
    
    os.makedirs(output_dir, exist_ok=True)
    
    extracted = 0
    skipped = 0
    errors = 0
    
    try:
        with zipfile.ZipFile(zip_path, 'r') as zf:
            json_entries = [e for e in zf.infolist() if e.filename.endswith('.json') and not e.is_dir()]
            
            print(f"Found {len(json_entries)} JSON files in {os.path.basename(zip_path)}")
            
            for i, entry in enumerate(json_entries):
                try:
                    # Fix encoding: Google Takeout uses UTF-8 but zipfile may decode as cp437
                    try:
                        filename = entry.filename
                        # If the filename looks garbled, try re-encoding
                        if any(ord(c) > 127 for c in filename):
                            try:
                                filename = entry.filename.encode('cp437').decode('utf-8')
                            except (UnicodeDecodeError, UnicodeEncodeError):
                                # Keep original if re-encoding fails
                                filename = entry.filename
                    except Exception:
                        filename = entry.filename
                    
                    # Sanitize path: replace problematic characters
                    safe_filename = filename
                    for bad_char in ['?', '*', ':', '"', '<', '>', '|']:
                        safe_filename = safe_filename.replace(bad_char, '_')
                    
                    target_path = os.path.join(output_dir, safe_filename)
                    target_dir = os.path.dirname(target_path)
                    os.makedirs(target_dir, exist_ok=True)
                    
                    # Extract file content
                    data = zf.read(entry.filename)
                    with open(target_path, 'wb') as f:
                        f.write(data)
                    
                    extracted += 1
                    
                    # Progress every 1000 files
                    if (i + 1) % 1000 == 0:
                        print(f"  Progress: {i + 1}/{len(json_entries)} extracted")
                        
                except Exception as e:
                    errors += 1
                    if errors <= 10:  # Only print first 10 errors
                        print(f"  WARN: Skipped {entry.filename}: {e}", file=sys.stderr)
    
    except zipfile.BadZipFile:
        print(f"ERROR: Corrupted ZIP file: {zip_path}", file=sys.stderr)
        return 1
    except Exception as e:
        print(f"ERROR: {e}", file=sys.stderr)
        return 1
    
    print(f"Done: {extracted} extracted, {errors} errors, {skipped} skipped")
    return 0

if __name__ == '__main__':
    if len(sys.argv) != 3:
        print(f"Usage: {sys.argv[0]} <zip_path> <output_dir>", file=sys.stderr)
        sys.exit(1)
    
    exit_code = extract_json_files(sys.argv[1], sys.argv[2])
    sys.exit(exit_code)
