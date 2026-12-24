# How many jobs of each lane may run at once. The scripts take their slots from here and nexus-alone.py
# closes them all. nexus-queue.py stays inside these and starts fewer when other people are busy.
SUITE_SLOTS=3
BROWSER_SLOTS=5
RUN_SLOTS=4
