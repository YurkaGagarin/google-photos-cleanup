import osxphotos
import json
import uuid
import sys
import os

def main():
    print("⏳ Initializing Apple Photos database. This may take a few minutes on large libraries...")
    try:
        db = osxphotos.PhotosDB()
    except Exception as e:
        print(f"❌ Failed to access Apple Photos database: {e}")
        sys.exit(1)
        
    photos = db.photos()
    print(f"✅ Database loaded. Found {len(photos)} photos in Apple Photos.")
    
    export_data = []
    
    # Collect: uuid, original filename, date, fingerprint
    for p in photos:
        # Skip photos without a date or filename
        if not p.original_filename or not p.date:
            continue
            
        export_data.append({
            "uuid": p.uuid,
            "filename": p.original_filename,
            "date": str(p.date), # ISO
            "is_missing": p.ismissing,
            "fingerprint": p.fingerprint, # Apple's internal hash, if available
            "albums": p.albums
        })
        
    output_path = os.path.join("data", "icloud_index.json")
    with open(output_path, "w", encoding="utf-8") as f:
        json.dump(export_data, f, indent=2)
        
    print(f"✅ Successfully saved {len(export_data)} records to {output_path}")

if __name__ == "__main__":
    main()
